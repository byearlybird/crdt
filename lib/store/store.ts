import {
  STORE_STATE_VERSION,
  atomize,
  createClock,
  type AtomizedDocument,
  type Clock,
  type CollectionState,
  type Document,
  type StoreState,
} from "../core";
import { Emitter } from "../emitter";
import {
  assertDocumentIdUnchanged,
  assertDocumentNotDeleted,
  assertSafeRecordKey,
} from "./invariants";
import { applyChange, changedCollections, mergeStoreStates } from "./kernel";
import { doGet, doList } from "./operations";
import type { CollectionName, DocType, IdType, InputType, StoreConfig } from "./schema";
import { validate } from "./schema";
import { parseStoreState } from "./state";
import type { StoreChangeEvent } from "./types";

export type ListOptions<T> = {
  where?: (doc: T) => boolean;
};

export type StoreOptions = {
  replicaId: string;
  now?: () => number;
};

export type TransactionAPI<T extends StoreConfig> = {
  get<N extends CollectionName<T>>(collection: N, id: IdType<T[N]>): DocType<T[N]> | undefined;
  list<N extends CollectionName<T>>(
    collection: N,
    options?: ListOptions<DocType<T[N]>>,
  ): DocType<T[N]>[];
  put<N extends CollectionName<T>>(collection: N, data: InputType<T[N]>): DocType<T[N]>;
  patch<N extends CollectionName<T>>(
    collection: N,
    id: IdType<T[N]>,
    data: Partial<DocType<T[N]>>,
  ): DocType<T[N]>;
  remove<N extends CollectionName<T>>(collection: N, id: IdType<T[N]>): void;
};

type SynchronousCallback<T extends StoreConfig, R> = ((tx: TransactionAPI<T>) => R) &
  ([R] extends [never] ? unknown : R extends PromiseLike<unknown> ? never : unknown);

type MutationResult<T> = {
  state: StoreState;
  value: T;
};

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  if ((typeof value !== "object" && typeof value !== "function") || value === null) return false;
  return "then" in value && typeof value.then === "function";
}

export class Store<T extends StoreConfig> {
  #clock: Clock;
  #config: T;
  #emitter = new Emitter<StoreChangeEvent<T>>();
  #state: StoreState;

  constructor(config: T, options: StoreOptions) {
    this.#config = config;
    this.#clock = createClock(options.replicaId, options.now ? { now: options.now } : {});
    this.#state = {
      version: STORE_STATE_VERSION,
      collections: {},
    };

    for (const collectionName of Object.keys(config) as CollectionName<T>[]) {
      assertSafeRecordKey(collectionName, "collection name");
      this.#state.collections[collectionName] = { documents: {}, tombstones: {} };
    }
  }

  get<N extends CollectionName<T>>(collection: N, id: IdType<T[N]>): DocType<T[N]> | undefined {
    return this.#getFrom(this.#state, collection, id);
  }

  list<N extends CollectionName<T>>(
    collection: N,
    options?: ListOptions<DocType<T[N]>>,
  ): DocType<T[N]>[] {
    return this.#listFrom(this.#state, collection, options);
  }

  put<N extends CollectionName<T>>(collection: N, data: InputType<T[N]>): DocType<T[N]> {
    const result = this.#putInto(this.#state, collection, data);
    this.#commit(result.state);
    return result.value;
  }

  patch<N extends CollectionName<T>>(
    collection: N,
    id: IdType<T[N]>,
    data: Partial<DocType<T[N]>>,
  ): DocType<T[N]> {
    const result = this.#patchInto(this.#state, collection, id, data);
    this.#commit(result.state);
    return result.value;
  }

  remove<N extends CollectionName<T>>(collection: N, id: IdType<T[N]>): void {
    this.#commit(this.#removeFrom(this.#state, collection, id));
  }

  subscribe(callback: (event: StoreChangeEvent<T>) => void): () => void {
    return this.#emitter.subscribe(callback);
  }

  getState(): StoreState {
    return structuredClone(this.#state);
  }

  merge(input: unknown): StoreChangeEvent<T> {
    const snapshot = parseStoreState(input, new Set(Object.keys(this.#config)));
    this.#observeSnapshot(snapshot);
    return this.#commit(mergeStoreStates(this.#state, snapshot));
  }

  transact<R>(callback: SynchronousCallback<T, R>): R {
    let stagedState = this.#state;
    const tx: TransactionAPI<T> = {
      get: (collection, id) => this.#getFrom(stagedState, collection, id),
      list: (collection, options) => this.#listFrom(stagedState, collection, options),
      put: (collection, data) => {
        const result = this.#putInto(stagedState, collection, data);
        stagedState = result.state;
        return result.value;
      },
      patch: (collection, id, data) => {
        const result = this.#patchInto(stagedState, collection, id, data);
        stagedState = result.state;
        return result.value;
      },
      remove: (collection, id) => {
        stagedState = this.#removeFrom(stagedState, collection, id);
      },
    };

    const result = callback(tx);
    if (isPromiseLike(result)) {
      void Promise.resolve(result).catch(() => undefined);
      throw new TypeError("Transaction callbacks must be synchronous");
    }

    this.#commit(stagedState);
    return result;
  }

  #getFrom<N extends CollectionName<T>>(
    state: StoreState,
    collection: N,
    id: IdType<T[N]>,
  ): DocType<T[N]> | undefined {
    const current = this.#getCollectionFrom(state, collection);
    return doGet(current.documents, current.tombstones, id) as DocType<T[N]> | undefined;
  }

  #listFrom<N extends CollectionName<T>>(
    state: StoreState,
    collection: N,
    options?: ListOptions<DocType<T[N]>>,
  ): DocType<T[N]>[] {
    const current = this.#getCollectionFrom(state, collection);
    return doList(
      current.documents,
      current.tombstones,
      options?.where as ((doc: Document) => boolean) | undefined,
    ) as DocType<T[N]>[];
  }

  #putInto<N extends CollectionName<T>>(
    state: StoreState,
    collection: N,
    data: InputType<T[N]>,
  ): MutationResult<DocType<T[N]>> {
    const current = this.#getCollectionFrom(state, collection);
    const collectionConfig = this.#config[collection]!;
    const validated = validate(collectionConfig.schema, data) as DocType<T[N]>;
    const id = collectionConfig.getId(validated);
    assertSafeRecordKey(id, "document ID");
    for (const field of Object.keys(validated)) assertSafeRecordKey(field, "field name");
    assertDocumentNotDeleted(current.tombstones, id);

    const nextState = applyChange(state, {
      type: "write",
      collection,
      id,
      fields: atomize(validated as Document, this.#clock.tick()) as AtomizedDocument<Document>,
    });
    const value = this.#getFrom(nextState, collection, id as IdType<T[N]>)!;
    const merged = validate(collectionConfig.schema, value) as DocType<T[N]>;
    assertDocumentIdUnchanged(id, collectionConfig.getId(merged));
    return { state: nextState, value };
  }

  #patchInto<N extends CollectionName<T>>(
    state: StoreState,
    collection: N,
    id: IdType<T[N]>,
    data: Partial<DocType<T[N]>>,
  ): MutationResult<DocType<T[N]>> {
    assertSafeRecordKey(id, "document ID");
    for (const field of Object.keys(data)) assertSafeRecordKey(field, "field name");
    const current = this.#getCollectionFrom(state, collection);
    if (!current.documents[id]) {
      throw new Error(`Cannot patch non-existent document "${id}"`);
    }

    const nextState = applyChange(state, {
      type: "write",
      collection,
      id,
      fields: atomize(data as Document, this.#clock.tick()),
    });
    const value = this.#getFrom(nextState, collection, id)!;
    const collectionConfig = this.#config[collection]!;
    const validated = validate(collectionConfig.schema, value) as DocType<T[N]>;
    assertDocumentIdUnchanged(id, collectionConfig.getId(validated));
    return { state: nextState, value };
  }

  #removeFrom<N extends CollectionName<T>>(
    state: StoreState,
    collection: N,
    id: IdType<T[N]>,
  ): StoreState {
    assertSafeRecordKey(id, "document ID");
    this.#getCollectionFrom(state, collection);
    return applyChange(state, {
      type: "remove",
      collection,
      id,
      stamp: this.#clock.tick(),
    });
  }

  #getCollectionFrom<N extends CollectionName<T>>(
    state: StoreState,
    collection: N,
  ): CollectionState<Document> {
    if (!(collection in this.#config)) {
      throw new Error(`Collection "${collection}" not found`);
    }
    return state.collections[collection]!;
  }

  #commit(nextState: StoreState): StoreChangeEvent<T> {
    const event = {} as StoreChangeEvent<T>;
    for (const collection of changedCollections(this.#state, nextState)) {
      if (collection in this.#config) {
        (event as Record<string, true>)[collection] = true;
      }
    }

    this.#state = nextState;
    if (Object.keys(event).length > 0) this.#emitter.emit(event);
    return event;
  }

  #observeSnapshot(snapshot: StoreState): void {
    for (const collection of Object.values(snapshot.collections)) {
      for (const document of Object.values(collection.documents)) {
        for (const atom of Object.values(document)) this.#clock.observe(atom["~ts"]);
      }
      for (const stamp of Object.values(collection.tombstones)) this.#clock.observe(stamp);
    }
  }
}

export function createStore<T extends StoreConfig>(config: T, options: StoreOptions): Store<T> {
  return new Store(config, options);
}
