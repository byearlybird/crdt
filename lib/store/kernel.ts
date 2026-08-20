import {
  STORE_STATE_VERSION,
  mergeCollections,
  mergeDocs,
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
  const collection = state.collections[change.collection] ?? {
    documents: {},
    tombstones: {},
  };

  if (change.type === "write") {
    if (collection.tombstones[change.id]) return state;
    const currentDocument = collection.documents[change.id];
    const nextDocument = currentDocument
      ? mergeDocs(currentDocument, change.fields)
      : (change.fields as AtomizedDocument<Document>);
    if (nextDocument === currentDocument) return state;

    return replaceCollection(state, change.collection, {
      documents: { ...collection.documents, [change.id]: nextDocument },
      tombstones: collection.tombstones,
    });
  }

  const currentTombstone = collection.tombstones[change.id];
  const nextTombstone =
    currentTombstone && currentTombstone > change.stamp ? currentTombstone : change.stamp;
  const hasDocument = change.id in collection.documents;
  if (!hasDocument && nextTombstone === currentTombstone) return state;

  let documents = collection.documents;
  if (hasDocument) {
    documents = { ...collection.documents };
    delete documents[change.id];
  }
  return replaceCollection(state, change.collection, {
    documents,
    tombstones: { ...collection.tombstones, [change.id]: nextTombstone },
  });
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

function replaceCollection(
  state: StoreState,
  name: string,
  collection: StoreState["collections"][string],
): StoreState {
  return {
    version: STORE_STATE_VERSION,
    collections: { ...state.collections, [name]: collection },
  };
}
