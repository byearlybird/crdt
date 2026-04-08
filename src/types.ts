import type { StandardSchemaV1 } from "@standard-schema/spec";

export type { StandardSchemaV1 };

// --- Collection config ---

declare const _collectionBrand: unique symbol;

export type StoreRecord = {
	readonly id: string;
};

export type StoreSchema = StandardSchemaV1<unknown, StoreRecord>;

export type CollectionConfig<S extends StoreSchema = StoreSchema> = {
	readonly [_collectionBrand]: true;
	readonly schema: S;
	readonly initial?: StandardSchemaV1.InferOutput<S>[];
};

export type CollectionsConfig = {
	[name: string]: CollectionConfig<StoreSchema>;
};

export type StoreConfig<C extends CollectionsConfig = CollectionsConfig> = {
	readonly collections: C;
	readonly persister?: StorePersister;
};

// --- Type inference ---

export type InferRecord<C> =
	C extends CollectionConfig<infer S> ? StandardSchemaV1.InferOutput<S> : never;

export type InferInput<C> =
	C extends CollectionConfig<infer S> ? StandardSchemaV1.InferInput<S> : never;

// --- Collection handle ---

export type CollectionHandle<T extends StoreRecord, TInput = T> = {
	readonly data: ReadonlyMap<string, Readonly<T>>;
	insert(record: TInput): Promise<void>;
	update(
		id: string,
		delta: Partial<Omit<T, "id">> | ((prev: T) => T),
	): Promise<void>;
	remove(id: string): Promise<void>;
	snapshot(): T[];
};

// --- Transaction ---

export type CollectionTransaction<T extends StoreRecord, TInput = T> = {
	insert(record: TInput): void;
	update(id: string, delta: Partial<Omit<T, "id">> | ((prev: T) => T)): void;
	remove(id: string): void;
};

export type StoreTransaction<C extends CollectionsConfig> = {
	[K in keyof C]: CollectionTransaction<InferRecord<C[K]>, InferInput<C[K]>>;
};

// --- Events ---

export type StoreSingleMutateEvent =
	| {
			readonly collection: string;
			readonly op: "insert";
			readonly id: string;
			readonly record: unknown;
			readonly previous: null;
	  }
	| {
			readonly collection: string;
			readonly op: "update";
			readonly id: string;
			readonly record: unknown;
			readonly previous: unknown;
	  }
	| {
			readonly collection: string;
			readonly op: "remove";
			readonly id: string;
			readonly record: null;
			readonly previous: unknown;
	  };

export type StoreMutateEvent = {
	readonly mutations: ReadonlyArray<StoreSingleMutateEvent>;
};

export type StoreSubscribeEvent =
	| {
			readonly phase: "optimistic";
			readonly mutations: ReadonlyArray<StoreSingleMutateEvent>;
	  }
	| {
			readonly phase: "commit";
			readonly mutations: ReadonlyArray<StoreSingleMutateEvent>;
	  }
	| {
			readonly phase: "rollback";
			readonly mutations: ReadonlyArray<StoreSingleMutateEvent>;
			readonly reason: unknown;
	  };

export type StoreSubscribeOptions = {
	readonly onError?: (error: unknown, event: StoreSubscribeEvent) => void;
};

// --- Persister ---

export type StorePersistContext = {
	readonly event: StoreMutateEvent;
	readonly abort: (reason?: string) => void;
};

export type StorePersister = (ctx: StorePersistContext) => void | Promise<void>;

// --- Store ---

export type Store<C extends CollectionsConfig> = {
	[K in keyof C]: CollectionHandle<InferRecord<C[K]>, InferInput<C[K]>>;
} & {
	batch(transaction: (tx: StoreTransaction<C>) => void): Promise<void>;
	subscribe(
		callback: (event: StoreSubscribeEvent) => void,
		options?: StoreSubscribeOptions,
	): () => void;
	dispose(): void;
};
