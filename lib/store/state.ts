import {
  KEYS,
  STORE_STATE_VERSION,
  asStamp,
  assertJsonValue,
  type AtomizedDocument,
  type Document,
  type StoreState,
} from "../core";

export function parseStoreState(
  input: unknown,
  configuredCollections: ReadonlySet<string>,
): StoreState {
  const root = asRecord(input, "store state");
  if (root["version"] !== STORE_STATE_VERSION) {
    throw new Error(`Unsupported store state version: ${String(root["version"])}`);
  }

  const inputCollections = asRecord(root["collections"], "store collections");
  const collections: StoreState["collections"] = {};
  for (const [name, inputCollection] of Object.entries(inputCollections)) {
    assertSafeKey(name, "collection");
    if (!configuredCollections.has(name)) {
      throw new Error(`Collection "${name}" is not configured in this store`);
    }

    const collection = asRecord(inputCollection, `collection "${name}"`);
    const inputDocuments = asRecord(collection["documents"], `documents in "${name}"`);
    const inputTombstones = asRecord(collection["tombstones"], `tombstones in "${name}"`);
    const documents: Record<string, AtomizedDocument<Document>> = {};
    const tombstones: Record<string, ReturnType<typeof asStamp>> = {};

    for (const [id, inputDocument] of Object.entries(inputDocuments)) {
      assertSafeKey(id, "document ID");
      const fields = asRecord(inputDocument, `document "${name}/${id}"`);
      const document: Record<string, unknown> = {};
      for (const [field, inputAtom] of Object.entries(fields)) {
        assertSafeKey(field, "field");
        const atom = asRecord(inputAtom, `atom "${name}/${id}/${field}"`);
        const inputStamp = atom[KEYS.TS];
        if (!(KEYS.VAL in atom) || typeof inputStamp !== "string") {
          throw new Error(`Invalid atom "${name}/${id}/${field}"`);
        }
        assertJsonValue(atom[KEYS.VAL], `${name}/${id}/${field}`);
        document[field] = {
          [KEYS.VAL]: structuredClone(atom[KEYS.VAL]),
          [KEYS.TS]: asStamp(inputStamp),
        };
      }
      documents[id] = document as AtomizedDocument<Document>;
    }

    for (const [id, stamp] of Object.entries(inputTombstones)) {
      assertSafeKey(id, "document ID");
      if (typeof stamp !== "string") throw new Error(`Invalid tombstone "${name}/${id}"`);
      tombstones[id] = asStamp(stamp);
    }

    collections[name] = { documents, tombstones };
  }

  return { version: STORE_STATE_VERSION, collections };
}

function asRecord(value: unknown, name: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`Invalid ${name}`);
  }
  return value as Record<string, unknown>;
}

function assertSafeKey(key: string, kind: string): void {
  if (key === "__proto__") throw new Error(`Unsafe ${kind}: "${key}"`);
}
