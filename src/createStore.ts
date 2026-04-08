import type { StandardSchemaV1 } from "@standard-schema/spec";
import { createBatchIntent } from "./createBatchIntent.ts";
import {
	type CollectionState,
	createMutationRuntime,
	type MutationRuntime,
} from "./createMutationRuntime.ts";
import type {
	CollectionConfig,
	CollectionHandle,
	CollectionsConfig,
	SchemaCollectionConfig,
	Store,
	StoreConfig,
	StoreTransaction,
} from "./types.ts";

export function collection<
	S extends StandardSchemaV1,
	Id extends string = string,
>(config: {
	schema: S;
	getId: (record: StandardSchemaV1.InferOutput<S>) => Id;
	initial?: StandardSchemaV1.InferOutput<S>[];
}): SchemaCollectionConfig<S, Id>;
export function collection<T, Id extends string = string>(config: {
	getId: (record: T) => Id;
	initial?: T[];
}): CollectionConfig<T, Id>;
export function collection(
	// biome-ignore lint/suspicious/noExplicitAny: overload implementation
	config: any,
) {
	return config;
}

function createCollections(
	config: CollectionsConfig,
): Map<string, CollectionState> {
	const collections = new Map<string, CollectionState>();
	for (const [name, cfg] of Object.entries(config)) {
		const schema =
			"schema" in cfg ? (cfg.schema as StandardSchemaV1) : undefined;
		const committed = new Map<string, unknown>();
		if (cfg.initial) {
			for (const record of cfg.initial) {
				committed.set(cfg.getId(record as never), record);
			}
		}
		collections.set(name, {
			committed,
			getId: cfg.getId as (record: unknown) => string,
			schema,
		});
	}
	return collections;
}

function createEnqueueTransaction<C extends CollectionsConfig>(
	runtime: MutationRuntime,
	collections: ReadonlyMap<string, CollectionState>,
): (transaction: (tx: StoreTransaction<C>) => void) => Promise<void> {
	return (transaction) => {
		runtime.assertNotDisposed();

		const intent = createBatchIntent<C>(
			collections,
			runtime.getCollectionData,
			transaction,
		);
		if (!intent) {
			return Promise.resolve();
		}
		return runtime.enqueue(intent);
	};
}

function createCollectionHandle<T, Id extends string, TInput = T>(
	name: string,
	runtime: MutationRuntime,
	enqueueTransaction: (
		transaction: (tx: Record<string, unknown>) => void,
	) => Promise<void>,
): CollectionHandle<T, Id, TInput> {
	return {
		get data(): ReadonlyMap<Id, Readonly<T>> {
			return runtime.getCollectionData(name) as ReadonlyMap<Id, Readonly<T>>;
		},

		insert(record: TInput): Promise<void> {
			return enqueueTransaction((tx) => {
				(tx[name] as { insert(record: TInput): void }).insert(record);
			});
		},

		update(id: Id, delta: Partial<T> | ((prev: T) => T)): Promise<void> {
			return enqueueTransaction((tx) => {
				(
					tx[name] as {
						update(id: Id, delta: Partial<T> | ((prev: T) => T)): void;
					}
				).update(id, delta);
			});
		},

		remove(id: Id): Promise<void> {
			return enqueueTransaction((tx) => {
				(tx[name] as { remove(id: Id): void }).remove(id);
			});
		},

		snapshot(): T[] {
			return Array.from(runtime.getCollectionData(name).values()) as T[];
		},
	};
}

export function createStore<C extends CollectionsConfig>(
	config: StoreConfig<C>,
): Store<C> {
	const collections = createCollections(config.collections);
	const runtime = createMutationRuntime(collections, config.persister);
	const enqueueTransaction = createEnqueueTransaction<C>(runtime, collections);

	return {
		...Object.fromEntries(
			Array.from(collections, ([name]) => [
				name,
				createCollectionHandle(name, runtime, enqueueTransaction),
			]),
		),

		batch(transaction: (tx: StoreTransaction<C>) => void): Promise<void> {
			return enqueueTransaction(transaction);
		},

		subscribe: runtime.subscribe,
		dispose: runtime.dispose,
	} as Store<C>;
}
