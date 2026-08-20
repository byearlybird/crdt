import {
  createReadLens,
  isDeleted,
  type Collection,
  type Document,
  type Tombstones,
} from "../core";

export function doGet<T extends Document>(
  docs: Collection<T>,
  tombstones: Tombstones,
  id: string,
): T | undefined {
  if (isDeleted(id, tombstones)) return undefined;
  const current = docs[id];
  return current ? createReadLens<T>(current) : undefined;
}

export function doList<T extends Document>(
  docs: Collection<T>,
  tombstones: Tombstones,
  where?: (doc: T) => boolean,
): T[] {
  const results: T[] = [];
  for (const [id, document] of Object.entries(docs)) {
    if (isDeleted(id, tombstones)) continue;
    const doc = createReadLens<T>(document);
    if (!where || where(doc)) results.push(doc);
  }
  return results;
}
