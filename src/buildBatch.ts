import type { StandardSchemaV1 } from "@standard-schema/spec";
import { SchemaError } from "./errors.ts";
import type { Batch, CollectionState, Mutation } from "./internalTypes.ts";
import type { CollectionsConfig, StoreBatch, StoreMutation } from "./types.ts";

function mustGet<K, V>(map: ReadonlyMap<K, V>, key: K): V {
	const value = map.get(key);
	if (value === undefined) {
		throw new Error(`Invariant: missing key ${String(key)}`);
	}
	return value;
}

function mergeDelta(existing: unknown, delta: unknown): unknown {
	return typeof delta === "function"
		? (delta as (value: unknown) => unknown)(existing)
		: { ...(existing as object), ...(delta as object) };
}

function parseWithSchema<S extends StandardSchemaV1>(
	schema: S,
	record: unknown,
): StandardSchemaV1.InferOutput<S> {
	const result = schema["~standard"].validate(record);
	if (result instanceof Promise) {
		throw new TypeError("Async schema validation is not supported.");
	}
	if (result.issues) {
		throw new SchemaError(result.issues);
	}
	return result.value;
}

export function buildBatch<C extends CollectionsConfig>(
	collections: ReadonlyMap<string, CollectionState>,
	getCollectionData: (name: string) => ReadonlyMap<string, unknown>,
	runBatch: (batch: StoreBatch<C>) => void,
): Batch | null {
	const mutations: Mutation[] = [];
	const optimisticMutations: StoreMutation[] = [];

	const views = new Map<string, Map<string, unknown>>();
	for (const name of collections.keys()) {
		views.set(name, new Map(getCollectionData(name)));
	}

	const batch: Record<string, unknown> = {};
	for (const [name, col] of collections) {
		batch[name] = {
			insert(record: unknown): void {
				const parsed = parseWithSchema(col.schema, record);
				const id = parsed.id;
				const mutation: Mutation = {
					collection: name,
					op: "insert",
					id,
					data: parsed,
				};
				const optimisticEvent: StoreMutation = {
					collection: name,
					op: "insert",
					id,
					record: parsed,
					previous: null,
				};

				const view = mustGet(views, name);
				if (view.has(id)) {
					throw new Error(`Record with ID "${id}" already exists`);
				}

				view.set(id, optimisticEvent.record);
				mutations.push(mutation);
				optimisticMutations.push(optimisticEvent);
			},

			update(id: string, delta: unknown): void {
				const view = mustGet(views, name);
				const existing = view.get(id);
				if (existing === undefined) {
					throw new Error(`Record with ID "${id}" does not exist`);
				}

				const merged = mergeDelta(existing, delta);
				const parsed = parseWithSchema(col.schema, merged);
				if (parsed.id !== id) {
					throw new Error("Record id cannot change during update");
				}
				const mutation: Mutation = {
					collection: name,
					op: "update",
					id,
					data: parsed,
				};
				const optimisticEvent: StoreMutation = {
					collection: name,
					op: "update",
					id,
					record: parsed,
					previous: existing,
				};

				view.set(id, optimisticEvent.record);
				mutations.push(mutation);
				optimisticMutations.push(optimisticEvent);
			},

			remove(id: string): void {
				const view = mustGet(views, name);
				const existing = view.get(id);
				if (existing === undefined) {
					throw new Error(`Record with ID "${id}" does not exist`);
				}

				const mutation: Mutation = {
					collection: name,
					op: "remove",
					id,
				};
				const optimisticEvent: StoreMutation = {
					collection: name,
					op: "remove",
					id,
					record: null,
					previous: existing,
				};

				view.delete(id);
				mutations.push(mutation);
				optimisticMutations.push(optimisticEvent);
			},
		};
	}

	runBatch(batch as StoreBatch<C>);

	if (mutations.length === 0) {
		return null;
	}

	return {
		mutations,
		optimisticEvent: {
			mutations: optimisticMutations,
		},
	};
}
