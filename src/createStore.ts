import type { StandardSchemaV1 } from "@standard-schema/spec";
import { buildBatch } from "./buildBatch.ts";
import { createStoreEngine } from "./createStoreEngine.ts";
import type {
	CollectionName,
	CollectionState,
	StoreEngine,
} from "./internalTypes.ts";
import type {
	CollectionBatch,
	CollectionConfig,
	CollectionHandle,
	CollectionsConfig,
	InferInput,
	InferRecord,
	Store,
	StoreBatch,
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

function createCollectionHandle<
	C extends CollectionsConfig,
	K extends CollectionName<C>,
>(
	name: K,
	runtime: StoreEngine,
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

export function createStore<C extends CollectionsConfig>(
	config: StoreConfig<C>,
): Store<C> {
	const collections = createCollections(config.collections);
	const runtime = createStoreEngine(collections, config.persister);

	function enqueueBatch(
		runBatch: (batch: StoreBatch<C>) => void,
	): Promise<void> {
		try {
			runtime.assertNotDisposed();
			const queuedBatch = buildBatch<C>(
				collections,
				runtime.getCollectionData,
				runBatch,
			);
			if (!queuedBatch) return Promise.resolve();
			return runtime.enqueue(queuedBatch);
		} catch (error) {
			return Promise.reject(error);
		}
	}

	const handles = {} as {
		[K in keyof C]: CollectionHandle<InferRecord<C[K]>, InferInput<C[K]>>;
	};
	for (const name of Object.keys(config.collections) as CollectionName<C>[]) {
		handles[name] = createCollectionHandle<C, typeof name>(
			name,
			runtime,
			enqueueBatch,
		);
	}

	return {
		...handles,
		batch: enqueueBatch,
		subscribe: runtime.subscribe,
		dispose: runtime.dispose,
	};
}
