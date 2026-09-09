import type { StandardSchemaV1 } from "@standard-schema/spec";
import type {
	CollectionsConfig,
	StoreMutation,
	StoreRecord,
	StoreSubscribeEvent,
	StoreSubscribeOptions,
} from "./types.ts";

export type CollectionName<C extends CollectionsConfig> = Extract<
	keyof C,
	string
>;

export type QueuedMutation = {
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
	mutations: QueuedMutation[];
	optimisticMutations: StoreMutation[];
};

export type StoreEngine = {
	getCollectionData(name: string): ReadonlyMap<string, unknown>;
	enqueue(batch: Batch): Promise<void>;
	settle(): Promise<void>;
	subscribe(
		callback: (event: StoreSubscribeEvent) => void,
		options?: StoreSubscribeOptions,
	): () => void;
	dispose(): void;
	assertNotDisposed(): void;
};
