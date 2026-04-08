import type { StandardSchemaV1 } from "@standard-schema/spec";
import { buildBatch } from "./buildBatch.ts";
import type {
	CollectionHandles,
	CollectionName,
	CollectionState,
	MutationRuntime,
} from "./internalTypes.ts";
import { createMutationRuntime } from "./createMutationRuntime.ts";
import type {
	CollectionBatch,
	StoreBatch,
	CollectionConfig,
	CollectionHandle,
	CollectionsConfig,
	InferInput,
	InferRecord,
	Store,
	StoreConfig,
	StoreRecord,
	StoreSchema,
} from "./types.ts";

export function collection<S extends StoreSchema>(config: {
	schema: S;
	initial?: StandardSchemaV1.InferOutput<S>[];
}): CollectionConfig<S> {
	return config;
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

function createEnqueueBatch<C extends CollectionsConfig>(
	runtime: MutationRuntime,
	collections: ReadonlyMap<string, CollectionState>,
): (runBatch: (batch: StoreBatch<C>) => void) => Promise<void> {
	return (runBatch) => {
		try {
			runtime.assertNotDisposed();

			const queuedBatch = buildBatch<C>(
				collections,
				runtime.getCollectionData,
				runBatch,
			);
			if (!queuedBatch) {
				return Promise.resolve();
			}
			return runtime.enqueue(queuedBatch);
		} catch (error) {
			return Promise.reject(error);
		}
	};
}

function createCollectionHandle<
	C extends CollectionsConfig,
	K extends CollectionName<C>,
>(
	name: K,
	runtime: MutationRuntime,
	enqueueBatch: (runBatch: (batch: StoreBatch<C>) => void) => Promise<void>,
): CollectionHandle<InferRecord<C[K]>, InferInput<C[K]>> {
	type RecordType = InferRecord<C[K]>;
	type InputType = InferInput<C[K]>;
	type Delta =
		| Partial<Omit<RecordType, "id">>
		| ((prev: RecordType) => RecordType);

	function getData(): ReadonlyMap<string, RecordType> {
		return runtime.getCollectionData(name) as ReadonlyMap<string, RecordType>;
	}

	function getCollectionBatch(
		batch: StoreBatch<C>,
	): CollectionBatch<RecordType, InputType> {
		return batch[name] as CollectionBatch<RecordType, InputType>;
	}

	return {
		get data(): ReadonlyMap<string, Readonly<RecordType>> {
			return getData();
		},

		insert(record: InputType): Promise<void> {
			return enqueueBatch((batch) => {
				getCollectionBatch(batch).insert(record);
			});
		},

		update(id: string, delta: Delta): Promise<void> {
			return enqueueBatch((batch) => {
				getCollectionBatch(batch).update(id, delta);
			});
		},

		remove(id: string): Promise<void> {
			return enqueueBatch((batch) => {
				getCollectionBatch(batch).remove(id);
			});
		},

		snapshot(): RecordType[] {
			return Array.from(getData().values());
		},
	};
}

function createCollectionHandles<C extends CollectionsConfig>(
	config: C,
	runtime: MutationRuntime,
	enqueueBatch: (runBatch: (batch: StoreBatch<C>) => void) => Promise<void>,
): CollectionHandles<C> {
	const names = Object.keys(config) as CollectionName<C>[];
	const handles: Partial<CollectionHandles<C>> = {};
	for (const name of names) {
		handles[name] = createCollectionHandle<C, typeof name>(
			name,
			runtime,
			enqueueBatch,
		);
	}
	return handles as CollectionHandles<C>;
}

export function createStore<C extends CollectionsConfig>(
	config: StoreConfig<C>,
): Store<C> {
	const collections = createCollections(config.collections);
	const runtime = createMutationRuntime(collections, config.persister);
	const enqueueBatch = createEnqueueBatch<C>(runtime, collections);
	const collectionHandles = createCollectionHandles(
		config.collections,
		runtime,
		enqueueBatch,
	);

	const store: Store<C> = {
		...collectionHandles,
		batch(runBatch: (batch: StoreBatch<C>) => void): Promise<void> {
			return enqueueBatch(runBatch);
		},

		subscribe: runtime.subscribe,
		dispose: runtime.dispose,
	};

	return store;
}
