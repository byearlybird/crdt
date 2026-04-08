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
	Store,
	StoreConfig,
	StoreRecord,
	StoreSchema,
	StoreTransaction,
} from "./types.ts";

export function collection<S extends StoreSchema>(config: {
	schema: S;
	initial?: StandardSchemaV1.InferOutput<S>[];
}): CollectionConfig<S> {
	return config as CollectionConfig<S>;
}

function createCollections(
	config: CollectionsConfig,
): Map<string, CollectionState> {
	const collections = new Map<string, CollectionState>();
	for (const [name, cfg] of Object.entries(config)) {
		const committed = new Map<string, unknown>();
		if (cfg.initial) {
			for (const record of cfg.initial) {
				committed.set(record.id, record);
			}
		}
		collections.set(name, {
			committed,
			schema: cfg.schema as StandardSchemaV1<unknown, StoreRecord>,
		});
	}
	return collections;
}

function createEnqueueTransaction<C extends CollectionsConfig>(
	runtime: MutationRuntime,
	collections: ReadonlyMap<string, CollectionState>,
): (transaction: (tx: StoreTransaction<C>) => void) => Promise<void> {
	return (transaction) => {
		try {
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
		} catch (error) {
			return Promise.reject(error);
		}
	};
}

function createCollectionHandle<T extends StoreRecord, TInput = T>(
	name: string,
	runtime: MutationRuntime,
	enqueueTransaction: (
		transaction: (tx: Record<string, unknown>) => void,
	) => Promise<void>,
): CollectionHandle<T, TInput> {
	return {
		get data(): ReadonlyMap<string, Readonly<T>> {
			return runtime.getCollectionData(name) as ReadonlyMap<
				string,
				Readonly<T>
			>;
		},

		insert(record: TInput): Promise<void> {
			return enqueueTransaction((tx) => {
				(tx[name] as { insert(record: TInput): void }).insert(record);
			});
		},

		update(
			id: string,
			delta: Partial<Omit<T, "id">> | ((prev: T) => T),
		): Promise<void> {
			return enqueueTransaction((tx) => {
				(
					tx[name] as {
						update(
							id: string,
							delta: Partial<Omit<T, "id">> | ((prev: T) => T),
						): void;
					}
				).update(id, delta);
			});
		},

		remove(id: string): Promise<void> {
			return enqueueTransaction((tx) => {
				(tx[name] as { remove(id: string): void }).remove(id);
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
