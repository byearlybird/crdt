import type { Tombstones } from "../core";

export function assertDocumentNotDeleted(tombstones: Tombstones, id: string): void {
  if (tombstones[id]) {
    throw new Error(`Cannot put deleted document "${id}"; deleted IDs cannot be reused`);
  }
}

export function assertDocumentIdUnchanged(currentId: string, nextId: string): void {
  if (currentId !== nextId) {
    throw new Error(`Cannot change document ID from "${currentId}" to "${nextId}"`);
  }
}

export function assertSafeRecordKey(key: string, kind: string): void {
  if (key === "__proto__") {
    throw new Error(`Unsafe ${kind}: "${key}"`);
  }
}
