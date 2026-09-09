import { AbortError, DisposedError } from "./errors.ts";
import type {
	Batch,
	CollectionState,
	QueuedMutation,
	StoreEngine,
} from "./internal.ts";
import type {
	StoreMutation,
	StorePersister,
	StoreSubscribeEvent,
	StoreSubscribeOptions,
} from "./types.ts";
import { mustGet } from "./utils.ts";

type PendingBatch = Batch & {
	promise: Promise<void>;
	resolve: () => void;
	reject: (reason: unknown) => void;
};

type Subscriber = {
	readonly callback: (event: StoreSubscribeEvent) => void;
	readonly onError?: StoreSubscribeOptions["onError"];
};
function applySingleMutation(
	target: Map<string, unknown>,
	mutation: QueuedMutation,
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
	mutations: QueuedMutation[],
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
		viewMaps.set(key, value);
	}
	return true;
}

export function createStoreEngine(
	collections: ReadonlyMap<string, CollectionState>,
	persister?: StorePersister,
): StoreEngine {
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

	function resolveCommitMutations(batch: PendingBatch): StoreMutation[] {
		const scratchMaps = new Map<string, Map<string, unknown>>();
		const resolved: StoreMutation[] = [];
		for (const mutation of batch.mutations) {
			if (!scratchMaps.has(mutation.collection)) {
				const col = mustGet(collections, mutation.collection);
				scratchMaps.set(mutation.collection, new Map(col.committed));
			}
			const scratch = mustGet(scratchMaps, mutation.collection);
			const event = applySingleMutation(scratch, mutation);
			if (!event)
				throw new Error("Invariant: mutation failed during commit resolution");
			resolved.push(event);
		}
		return resolved;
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
		const keys = new Set<string>();
		for (const mutation of batch.mutations) {
			keys.add(`${mutation.collection}\0${mutation.id}`);
		}
		return keys;
	}

	function cascadeDependentBatches(failedBatch: Batch): PendingBatch[] {
		const touchedKeys = getTouchedRecordKeys(failedBatch);
		const cascaded: PendingBatch[] = [];

		for (let index = 0; index < pending.length; ) {
			const batch = pending[index];
			if (!batch) break;

			const touchesFailedRecord = batch.mutations.some((mutation) =>
				touchedKeys.has(`${mutation.collection}\0${mutation.id}`),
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
				const commitMutations = resolveCommitMutations(batch);
				if (persister) {
					await persister({
						mutations: commitMutations,
						abort(reason?: string) {
							throw new AbortError(reason);
						},
					});
					if (disposed) return;
				}

				pending.shift();
				applyBatchToCommitted(batch);
				invalidateCache();
				notify({ phase: "commit", mutations: commitMutations });
				batch.resolve();
			} catch (error) {
				pending.shift();
				const cascaded = cascadeDependentBatches(batch);
				invalidateCache();

				notify({
					phase: "rollback",
					mutations: batch.optimisticMutations,
					reason: error,
				});
				batch.reject(error);

				for (const cascadedBatch of cascaded) {
					notify({
						phase: "rollback",
						mutations: cascadedBatch.optimisticMutations,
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
		pending.push({ ...batch, promise, resolve, reject });
		invalidateCache();
		notify({
			phase: "optimistic",
			mutations: batch.optimisticMutations,
		});
		drainQueue();
		return promise;
	}

	async function settle(): Promise<void> {
		assertNotDisposed();
		const snapshot = pending.map((batch) => batch.promise);
		await Promise.allSettled(snapshot);
		assertNotDisposed();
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
		settle,
		subscribe,
		dispose,
		assertNotDisposed,
	};
}
