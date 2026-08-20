import {
  STORE_STATE_VERSION,
  mergeCollections,
  type AtomizedDocument,
  type Document,
  type Stamp,
  type StoreState,
} from "../core";

export type StoreChange =
  | {
      type: "write";
      collection: string;
      id: string;
      fields: Partial<AtomizedDocument<Document>>;
    }
  | {
      type: "remove";
      collection: string;
      id: string;
      stamp: Stamp;
    };

export function applyChange(state: StoreState, change: StoreChange): StoreState {
  const incoming: StoreState = {
    version: STORE_STATE_VERSION,
    collections: {
      [change.collection]:
        change.type === "write"
          ? {
              documents: {
                [change.id]: change.fields as AtomizedDocument<Document>,
              },
              tombstones: {},
            }
          : {
              documents: {},
              tombstones: { [change.id]: change.stamp },
            },
    },
  };
  return mergeStoreStates(state, incoming);
}

export function mergeStoreStates(local: StoreState, incoming: StoreState): StoreState {
  if (local.version !== incoming.version) {
    throw new Error(
      `Cannot merge store state version ${incoming.version} into version ${local.version}`,
    );
  }

  let mergedCollections = local.collections;
  for (const [name, incomingCollection] of Object.entries(incoming.collections)) {
    const localCollection = local.collections[name];
    const mergedCollection = localCollection
      ? mergeCollections(localCollection, incomingCollection)
      : incomingCollection;
    if (mergedCollection === localCollection) continue;

    if (mergedCollections === local.collections) {
      mergedCollections = { ...local.collections };
    }
    mergedCollections[name] = mergedCollection;
  }

  return mergedCollections === local.collections
    ? local
    : { version: STORE_STATE_VERSION, collections: mergedCollections };
}

export function changedCollections(previous: StoreState, next: StoreState): ReadonlySet<string> {
  const changed = new Set<string>();
  const names = new Set([...Object.keys(previous.collections), ...Object.keys(next.collections)]);
  for (const name of names) {
    if (previous.collections[name] !== next.collections[name]) changed.add(name);
  }
  return changed;
}
