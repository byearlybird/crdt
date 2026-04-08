import type { StandardSchemaV1 } from "@standard-schema/spec";
import type {
	CollectionHandle,
	CollectionsConfig,
	InferInput,
	InferRecord,
	StoreEvent,
	StoreRecord,
	StoreSubscribeEvent,
	StoreSubscribeOptions,
} from "./types.ts";

export type CollectionName<C extends CollectionsConfig> = Extract<
	keyof C,
	string
>;

export type CollectionHandles<C extends CollectionsConfig> = {
	[K in keyof C]: CollectionHandle<InferRecord<C[K]>, InferInput<C[K]>>;
};

export type Mutation = {
	collection: string;
	op: "insert" | "update" | "remove";
	id: string;
	data?: unknown;
};

export type CollectionState = {
	committed: Map<string, unknown>;
	schema: StandardSchemaV1<unknown, StoreRecord>;
};

export type Batch = {
	mutations: Mutation[];
	optimisticEvent: StoreEvent;
};

export type MutationRuntime = {
	getCollectionData(name: string): ReadonlyMap<string, unknown>;
	enqueue(batch: Batch): Promise<void>;
	subscribe(
		callback: (event: StoreSubscribeEvent) => void,
		options?: StoreSubscribeOptions,
	): () => void;
	dispose(): void;
	assertNotDisposed(): void;
};
