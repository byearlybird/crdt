import { AbortError, DisposedError } from "./errors.ts";
import type {
	Batch,
	CollectionState,
	Mutation,
	MutationRuntime,
} from "./internalTypes.ts";
import type {
	StoreEvent,
	StoreMutation,
	StorePersister,
	StoreSubscribeEvent,
	StoreSubscribeOptions,
} from "./types.ts";

function mustGet<K, V>(map: ReadonlyMap<K, V>, key: K): V {
	const value = map.get(key);
	if (value === undefined) {
		throw new Error(`Invariant: missing key ${String(key)}`);
	}
	return value;
}

type PendingBatch = Batch & {
	resolve: () => void;
	reject: (reason: unknown) => void;
};

type Subscriber = {
	readonly callback: (event: StoreSubscribeEvent) => void;
	readonly onError?: StoreSubscribeOptions["onError"];
};
function applySingleMutation(
	target: Map<string, unknown>,
	mutation: Mutation,
): StoreMutation | null {
	switch (mutation.op) {
		case "insert": {
			if (target.has(mutation.id)) return null;
			target.set(mutation.id, mutation.data);
			return {
				collection: mutation.collection,
				op: "insert",
				id: mutation.id,
				record: mutation.data,
				previous: null,
			};
		}
		case "update": {
			const existing = target.get(mutation.id);
			if (existing === undefined) return null;
			target.set(mutation.id, mutation.data);
			return {
				collection: mutation.collection,
				op: "update",
				id: mutation.id,
				record: mutation.data,
				previous: existing,
			};
		}
		case "remove": {
			const existing = target.get(mutation.id);
			if (existing === undefined) return null;
			target.delete(mutation.id);
			return {
				collection: mutation.collection,
				op: "remove",
				id: mutation.id,
				record: null,
				previous: existing,
			};
		}
	}
}

function applyBatchToViews(
	viewMaps: Map<string, Map<string, unknown>>,
	mutations: Mutation[],
): boolean {
	const affected = [
		...new Set(mutations.map((mutation) => mutation.collection)),
	];
	const scratch = new Map<string, Map<string, unknown>>();
	for (const name of affected) {
		const view = viewMaps.get(name);
		if (!view) return false;
		scratch.set(name, new Map(view));
	}
	for (const mutation of mutations) {
		const target = mustGet(scratch, mutation.collection);
		if (!applySingleMutation(target, mutation)) return false;
	}
	for (const [key, value] of scratch) {
		const view = mustGet(viewMaps, key);
		view.clear();
		for (const [entryKey, entryValue] of value) view.set(entryKey, entryValue);
	}
	return true;
}

export function createMutationRuntime(
	collections: ReadonlyMap<string, CollectionState>,
	persister?: StorePersister,
): MutationRuntime {
	const pending: PendingBatch[] = [];
	const subscribers = new Set<Subscriber>();
	const cachedData = new Map<string, ReadonlyMap<string, unknown>>();
	let processing = false;
	let disposed = false;

	function invalidateCache(): void {
		cachedData.clear();
	}

	function computeAllViews(): void {
		const viewMaps = new Map<string, Map<string, unknown>>();
		for (const [colName, col] of collections) {
			viewMaps.set(colName, new Map(col.committed));
		}
		for (const batch of pending) {
			applyBatchToViews(viewMaps, batch.mutations);
		}
		for (const [colName, view] of viewMaps) {
			cachedData.set(colName, view);
		}
	}

	function getCollectionData(name: string): ReadonlyMap<string, unknown> {
		if (!cachedData.has(name)) computeAllViews();
		return mustGet(cachedData, name);
	}

	function notify(event: StoreSubscribeEvent): void {
		for (const subscriber of subscribers) {
			try {
				subscriber.callback(event);
			} catch (error) {
				try {
					subscriber.onError?.(error, event);
				} catch {
					// Subscriber error handlers are isolated from store execution.
				}
			}
		}
	}

	function resolveEvent(batch: PendingBatch): StoreEvent {
		const scratchMaps = new Map<string, Map<string, unknown>>();
		const events: StoreMutation[] = [];
		for (const mutation of batch.mutations) {
			if (!scratchMaps.has(mutation.collection)) {
				const col = mustGet(collections, mutation.collection);
				scratchMaps.set(mutation.collection, new Map(col.committed));
			}
			const scratch = mustGet(scratchMaps, mutation.collection);
			const event = applySingleMutation(scratch, mutation);
			if (!event)
				throw new Error("Invariant: mutation failed during resolveEvent");
			events.push(event);
		}
		return { mutations: events };
	}

	function applyBatchToCommitted(batch: PendingBatch): void {
		for (const mutation of batch.mutations) {
			const col = mustGet(collections, mutation.collection);
			switch (mutation.op) {
				case "insert":
					col.committed.set(mutation.id, mutation.data);
					break;
				case "update": {
					mustGet(col.committed, mutation.id);
					col.committed.set(mutation.id, mutation.data);
					break;
				}
				case "remove":
					col.committed.delete(mutation.id);
					break;
			}
		}
	}

	function getTouchedRecordKeys(batch: Batch): Set<string> {
		return new Set(
			batch.mutations.map(
				(mutation) => `${mutation.collection}\u0000${mutation.id}`,
			),
		);
	}

	function cascadeDependentBatches(failedBatch: Batch): PendingBatch[] {
		const touchedKeys = getTouchedRecordKeys(failedBatch);
		const cascaded: PendingBatch[] = [];

		for (let index = 0; index < pending.length; ) {
			const batch = pending[index];
			if (!batch) break;

			const touchesFailedRecord = batch.mutations.some((mutation) =>
				touchedKeys.has(`${mutation.collection}\u0000${mutation.id}`),
			);
			if (!touchesFailedRecord) {
				index++;
				continue;
			}

			cascaded.push(batch);
			pending.splice(index, 1);
		}

		return cascaded;
	}

	function drainQueue(): void {
		if (processing) return;
		processing = true;
		void processNext();
	}

	async function processNext(): Promise<void> {
		while (pending.length > 0) {
			const batch = pending[0];
			if (!batch) break;

			try {
				const commitEvent = resolveEvent(batch);
				if (persister) {
					await persister({
						event: commitEvent,
						abort(reason?: string) {
							throw new AbortError(reason);
						},
					});
					if (disposed) return;
				}

				pending.shift();
				applyBatchToCommitted(batch);
				invalidateCache();
				notify({ phase: "commit", mutations: commitEvent.mutations });
				batch.resolve();
			} catch (error) {
				pending.shift();
				const cascaded = cascadeDependentBatches(batch);
				invalidateCache();

				notify({
					phase: "rollback",
					mutations: batch.optimisticEvent.mutations,
					reason: error,
				});
				batch.reject(error);

				for (const cascadedBatch of cascaded) {
					notify({
						phase: "rollback",
						mutations: cascadedBatch.optimisticEvent.mutations,
						reason: error,
					});
					cascadedBatch.reject(error);
				}
			}
		}
		processing = false;
	}

	function enqueue(batch: Batch): Promise<void> {
		const { promise, resolve, reject } = Promise.withResolvers<void>();
		pending.push({ ...batch, resolve, reject });
		invalidateCache();
		notify({
			phase: "optimistic",
			mutations: batch.optimisticEvent.mutations,
		});
		drainQueue();
		return promise;
	}

	function subscribe(
		callback: (event: StoreSubscribeEvent) => void,
		options?: StoreSubscribeOptions,
	): () => void {
		const subscriber: Subscriber = {
			callback,
			onError: options?.onError,
		};
		subscribers.add(subscriber);
		return () => subscribers.delete(subscriber);
	}

	function dispose(): void {
		disposed = true;
		for (const batch of pending) {
			batch.reject(new DisposedError());
		}
		pending.length = 0;
		for (const col of collections.values()) {
			col.committed.clear();
		}
		subscribers.clear();
		invalidateCache();
	}

	function assertNotDisposed(): void {
		if (disposed) throw new DisposedError();
	}

	return {
		getCollectionData,
		enqueue,
		subscribe,
		dispose,
		assertNotDisposed,
	};
}
