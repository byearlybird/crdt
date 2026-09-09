import { describe, expect, test } from "bun:test";
import { z } from "zod";
import { AbortError, DisposedError, SchemaError } from "./errors.ts";
import { createStore as baseCreateStore, collection } from "./store.ts";
import type {
	CollectionsConfig,
	Store,
	StoreMutation,
	StorePersister,
	StoreSubscribeEvent,
} from "./types.ts";

const TaskSchema = z.object({
	id: z.string(),
	title: z.string().min(1, "title required"),
	status: z.string(),
});

const NoteSchema = z.object({
	id: z.string(),
	body: z.string(),
});

type Task = z.infer<typeof TaskSchema>;
type Note = z.infer<typeof NoteSchema>;

const makeTask = (id: string, title = `Task ${id}`, status = "todo"): Task => ({
	id,
	title,
	status,
});
const makeNote = (id: string, body = `Note ${id}`): Note => ({ id, body });

const taskCollection = (initial?: Task[]) =>
	collection({ schema: TaskSchema, initial });

const noteCollection = (initial?: Note[]) =>
	collection({ schema: NoteSchema, initial });

function createTestStore<C extends CollectionsConfig>(
	collections: C,
	persister?: StorePersister,
): Store<C> {
	return baseCreateStore({ collections, persister });
}

describe("createStore", () => {
	describe("initialization", () => {
		test("creates store with multiple collections", () => {
			const store = createTestStore({
				tasks: taskCollection(),
				notes: noteCollection(),
			});

			expect(store.tasks.data.size).toBe(0);
			expect(store.notes.data.size).toBe(0);
		});

		test("initial data populates collections independently", () => {
			const store = createTestStore({
				tasks: taskCollection([makeTask("1"), makeTask("2")]),
				notes: noteCollection([makeNote("n1")]),
			});

			expect(store.tasks.data.size).toBe(2);
			expect(store.notes.data.size).toBe(1);
			expect(store.tasks.data.get("1")).toEqual(makeTask("1"));
			expect(store.notes.data.get("n1")).toEqual(makeNote("n1"));
		});

		test("returns the same data reference when unchanged", () => {
			const store = createTestStore({
				tasks: taskCollection([makeTask("1")]),
			});
			expect(store.tasks.data).toBe(store.tasks.data);
		});
	});

	describe("insert", () => {
		test("adds record to data", async () => {
			const store = createTestStore({
				tasks: taskCollection(),
			});
			const task = makeTask("1");
			await store.tasks.insert(task);
			expect(store.tasks.data.get("1")).toEqual(task);
		});

		test("rejects on duplicate id", async () => {
			const store = createTestStore({
				tasks: taskCollection([makeTask("1")]),
			});
			await expect(store.tasks.insert(makeTask("1"))).rejects.toThrow(
				"already exists",
			);
		});

		test("duplicate id rejection does not emit optimistic events", async () => {
			const events: StoreSubscribeEvent[] = [];
			const store = createTestStore({
				tasks: taskCollection([makeTask("1")]),
			});
			store.subscribe((event) => events.push(event));

			await expect(store.tasks.insert(makeTask("1"))).rejects.toThrow(
				"already exists",
			);
			expect(events).toEqual([]);
		});

		test("optimistic insert visible before commit", async () => {
			let resolveGate!: () => void;
			const gate = new Promise<void>((r) => {
				resolveGate = r;
			});
			const store = createTestStore(
				{
					tasks: taskCollection(),
				},
				async () => {
					await gate;
				},
			);

			const promise = store.tasks.insert(makeTask("1"));
			expect(store.tasks.data.has("1")).toBe(true);

			resolveGate();
			await promise;
		});
	});

	describe("update", () => {
		test("applies partial updates to existing records", async () => {
			const original = makeTask("1");
			const store = createTestStore({
				tasks: taskCollection([original]),
			});

			await store.tasks.update("1", { status: "done" });
			expect(store.tasks.data.get("1")).toEqual({
				...original,
				status: "done",
			});
		});

		test("object-form update excludes id at the type level", () => {
			const store = createTestStore({ tasks: taskCollection([makeTask("1")]) });

			// @ts-expect-error id is not allowed in object-form updates
			const patch: Parameters<typeof store.tasks.update>[1] = { id: "2" };
			void patch;
		});

		test("rejects if record does not exist", async () => {
			const store = createTestStore({
				tasks: taskCollection(),
			});
			await expect(
				store.tasks.update("nope", { status: "done" }),
			).rejects.toThrow("does not exist");
		});
	});

	describe("remove", () => {
		test("removes record from data", async () => {
			const store = createTestStore({ tasks: taskCollection([makeTask("1")]) });
			await store.tasks.remove("1");
			expect(store.tasks.data.has("1")).toBe(false);
		});

		test("rejects if record does not exist", async () => {
			const store = createTestStore({
				tasks: taskCollection(),
			});
			await expect(store.tasks.remove("nope")).rejects.toThrow(
				"does not exist",
			);
		});
	});

	describe("schema validation", () => {
		test("insert with failing schema rejects with SchemaError, record absent", async () => {
			const store = createTestStore({
				tasks: taskCollection(),
			});

			await expect(
				store.tasks.insert({ id: "1", title: "", status: "todo" }),
			).rejects.toBeInstanceOf(SchemaError);
			expect(store.tasks.data.has("1")).toBe(false);
		});

		test("update with failing schema rejects with SchemaError, record unchanged", async () => {
			const original = makeTask("1");
			const store = createTestStore({
				tasks: taskCollection([original]),
			});

			await expect(
				store.tasks.update("1", { title: "" }),
			).rejects.toBeInstanceOf(SchemaError);
			expect(store.tasks.data.get("1")).toEqual(original);
		});

		test("SchemaError exposes structured issues", async () => {
			const store = createTestStore({
				tasks: taskCollection(),
			});

			try {
				await store.tasks.insert({ id: "1", title: "", status: "todo" });
				expect.unreachable("should have thrown");
			} catch (e) {
				expect(e).toBeInstanceOf(SchemaError);
				expect((e as SchemaError).issues[0]?.message).toBe("title required");
			}
		});

		test("remove does not trigger schema", async () => {
			let validated = false;
			const trackingSchema = TaskSchema.transform((v) => {
				validated = true;
				return v;
			});
			const store = createTestStore({
				tasks: collection({
					schema: trackingSchema,
					initial: [makeTask("1")],
				}),
			});

			await store.tasks.remove("1");
			expect(validated).toBe(false);
		});

		test("T inferred from schema — no explicit generic needed", async () => {
			const store = createTestStore({
				items: collection({
					schema: z.object({ id: z.string(), value: z.number() }),
				}),
			});
			await expect(
				// @ts-expect-error — TypeScript rejects wrong shape, proving T was inferred
				store.items.insert({ id: "1", value: "not-a-number" }),
			).rejects.toBeInstanceOf(SchemaError);
			await store.items.insert({ id: "2", value: 42 });
		});

		test("collection() requires schema output with id: string", () => {
			createTestStore({
				// @ts-expect-error schema output must include string id
				items: collection({ schema: z.object({ value: z.number() }) }),
			});

			createTestStore({
				items: collection({
					// @ts-expect-error schema output id must be a string
					schema: z.object({ id: z.number(), value: z.number() }),
				}),
			});
		});

		test("insert accepts input type when schema has defaults", async () => {
			const SchemaWithDefaults = z.object({
				id: z.string().default(() => crypto.randomUUID()),
				title: z.string(),
				status: z.string().default("todo"),
			});
			const store = createTestStore({
				tasks: collection({
					schema: SchemaWithDefaults,
				}),
			});

			await store.tasks.insert({ title: "My task" });

			expect(store.tasks.data.size).toBe(1);
			const [record] = store.tasks.data.values();
			expect(record?.title).toBe("My task");
			expect(record?.status).toBe("todo");
			expect(typeof record?.id).toBe("string");
			expect(record?.id.length).toBeGreaterThan(0);
		});

		test("insert with defaults uses parsed output id", async () => {
			const Schema = z.object({
				id: z.string().default(() => "generated-id"),
				name: z.string(),
			});
			const store = createTestStore({
				items: collection({
					schema: Schema,
				}),
			});

			await store.items.insert({ name: "test" });

			expect(store.items.data.has("generated-id")).toBe(true);
			expect(store.items.data.get("generated-id")?.name).toBe("test");
		});

		test("update stores parsed schema output", async () => {
			const store = createTestStore({
				items: collection({
					schema: z.object({
						id: z.string(),
						title: z.string().transform((value) => value.trim()),
					}),
					initial: [{ id: "1", title: "first" }],
				}),
			});

			await store.items.update("1", { title: "  next  " });

			expect(store.items.data.get("1")?.title).toBe("next");
		});

		test("batch insert accepts input type when schema has defaults", async () => {
			const Schema = z.object({
				id: z.string().default(() => "batch-id"),
				value: z.string(),
			});
			const store = createTestStore({
				items: collection({
					schema: Schema,
				}),
			});

			await store.batch((tx) => {
				tx.items.insert({ value: "hello" });
			});

			expect(store.items.data.has("batch-id")).toBe(true);
			expect(store.items.data.get("batch-id")?.value).toBe("hello");
		});

		test("schema only applies to its collection, not others", async () => {
			const store = createTestStore({
				tasks: taskCollection(),
				notes: noteCollection(),
			});

			await store.notes.insert({ id: "n1", body: "free-form" });
			expect(store.notes.data.has("n1")).toBe(true);
		});
	});

	describe("convenience methods", () => {
		test("single-op helpers match one-op batch behavior", async () => {
			const direct = createTestStore({
				tasks: taskCollection([makeTask("1")]),
			});
			const batched = createTestStore({
				tasks: taskCollection([makeTask("1")]),
			});
			const directEvents: StoreSubscribeEvent[] = [];
			const batchedEvents: StoreSubscribeEvent[] = [];

			direct.subscribe((event) => directEvents.push(event));
			batched.subscribe((event) => batchedEvents.push(event));

			await direct.tasks.insert(makeTask("2"));
			await batched.batch((tx) => {
				tx.tasks.insert(makeTask("2"));
			});

			await direct.tasks.update("1", { status: "done" });
			await batched.batch((tx) => {
				tx.tasks.update("1", { status: "done" });
			});

			await direct.tasks.remove("2");
			await batched.batch((tx) => {
				tx.tasks.remove("2");
			});

			expect(direct.tasks.data).toEqual(batched.tasks.data);
			expect(directEvents).toEqual(batchedEvents);
		});
	});

	describe("settle", () => {
		test("resolves immediately when queue is empty", async () => {
			const store = createTestStore({
				tasks: taskCollection(),
			});

			await store.settle();
		});

		test("waits for current pending mutations", async () => {
			let resolveGate!: () => void;
			const gate = new Promise<void>((r) => {
				resolveGate = r;
			});
			const store = createTestStore(
				{
					tasks: taskCollection(),
				},
				async () => {
					await gate;
				},
			);

			const p1 = store.tasks.insert(makeTask("1"));
			const p2 = store.tasks.insert(makeTask("2"));
			let settled = false;

			const barrier = store.settle().then(() => {
				settled = true;
			});

			await Promise.resolve();
			expect(settled).toBe(false);

			resolveGate();
			await barrier;
			await Promise.all([p1, p2]);

			expect(store.tasks.data.has("1")).toBe(true);
			expect(store.tasks.data.has("2")).toBe(true);
		});

		test("does not wait for mutations queued after the call", async () => {
			let resolveFirst!: () => void;
			let resolveSecond!: () => void;
			const firstGate = new Promise<void>((r) => {
				resolveFirst = r;
			});
			const secondGate = new Promise<void>((r) => {
				resolveSecond = r;
			});
			let calls = 0;
			const store = createTestStore(
				{
					tasks: taskCollection(),
				},
				async () => {
					calls += 1;
					if (calls === 1) await firstGate;
					if (calls === 2) await secondGate;
				},
			);

			const p1 = store.tasks.insert(makeTask("1"));
			const barrier = store.settle();
			const p2 = store.tasks.insert(makeTask("2"));
			let secondSettled = false;
			void p2.finally(() => {
				secondSettled = true;
			});

			resolveFirst();
			await barrier;
			expect(secondSettled).toBe(false);

			resolveSecond();
			await Promise.all([p1, p2]);
		});

		test("resolves after queued failures settle", async () => {
			const store = createTestStore(
				{
					tasks: taskCollection(),
				},
				async (ctx) => {
					await Promise.resolve();
					if (
						ctx.mutations.some(
							(mutation) => mutation.op === "insert" && mutation.id === "A",
						)
					) {
						ctx.abort("fail A");
					}
				},
			);

			const pA = store.tasks.insert(makeTask("A"));
			const pB = store.tasks.insert(makeTask("B"));

			await store.settle();
			await expect(pA).rejects.toBeInstanceOf(AbortError);
			await pB;
		});

		test("rejects when called after dispose", async () => {
			const store = createTestStore({
				tasks: taskCollection(),
			});

			store.dispose();

			await expect(store.settle()).rejects.toBeInstanceOf(DisposedError);
		});

		test("rejects if the store is disposed while waiting", async () => {
			let resolveGate!: () => void;
			const gate = new Promise<void>((r) => {
				resolveGate = r;
			});
			const store = createTestStore(
				{
					tasks: taskCollection(),
				},
				async () => {
					await gate;
				},
			);

			const mutation = store.tasks.insert(makeTask("1"));
			const barrier = store.settle();

			store.dispose();

			await expect(barrier).rejects.toBeInstanceOf(DisposedError);
			await expect(mutation).rejects.toBeInstanceOf(DisposedError);
			resolveGate();
		});
	});

	describe("subscriptions", () => {
		test("insert fires optimistic then commit with correct event shape", async () => {
			const store = createTestStore({
				tasks: taskCollection(),
			});
			const events: StoreSubscribeEvent[] = [];
			store.subscribe((e) => events.push(e));

			const task = makeTask("1");
			await store.tasks.insert(task);

			expect(events).toHaveLength(2);
			expect(events[0]).toEqual({
				phase: "optimistic",
				mutations: [
					{
						collection: "tasks",
						op: "insert",
						id: "1",
						record: task,
						previous: null,
					},
				],
			});
			expect(events[1]).toEqual({
				phase: "commit",
				mutations: [
					{
						collection: "tasks",
						op: "insert",
						id: "1",
						record: task,
						previous: null,
					},
				],
			});
		});

		test("events from multiple collections tagged with collection name", async () => {
			const store = createTestStore({
				tasks: taskCollection(),
				notes: noteCollection(),
			});
			const events: StoreSubscribeEvent[] = [];
			store.subscribe((e) => events.push(e));

			await store.tasks.insert(makeTask("1"));
			await store.notes.insert(makeNote("n1"));

			const commits = events.filter((e) => e.phase === "commit");
			expect(commits[0]?.mutations[0]?.collection).toBe("tasks");
			expect(commits[1]?.mutations[0]?.collection).toBe("notes");
		});

		test("update fires with correct record and previous", async () => {
			const original = makeTask("1");
			const store = createTestStore({
				tasks: taskCollection([original]),
			});
			const events: StoreSubscribeEvent[] = [];
			store.subscribe((e) => events.push(e));

			await store.tasks.update("1", { status: "done" });

			expect(events[1]).toEqual({
				phase: "commit",
				mutations: [
					{
						collection: "tasks",
						op: "update",
						id: "1",
						record: { ...original, status: "done" },
						previous: original,
					},
				],
			});
		});

		test("remove fires with correct previous", async () => {
			const original = makeTask("1");
			const store = createTestStore({
				tasks: taskCollection([original]),
			});
			const events: StoreSubscribeEvent[] = [];
			store.subscribe((e) => events.push(e));

			await store.tasks.remove("1");

			expect(events[1]).toEqual({
				phase: "commit",
				mutations: [
					{
						collection: "tasks",
						op: "remove",
						id: "1",
						record: null,
						previous: original,
					},
				],
			});
		});

		test("unsubscribe stops notifications", async () => {
			const store = createTestStore({
				tasks: taskCollection(),
			});
			const events: StoreSubscribeEvent[] = [];
			const unsub = store.subscribe((e) => events.push(e));

			unsub();
			await store.tasks.insert(makeTask("1"));

			expect(events).toHaveLength(0);
		});

		test("throwing subscriber does not break store or other subscribers", async () => {
			const store = createTestStore({
				tasks: taskCollection(),
			});
			const goodEvents: StoreSubscribeEvent[] = [];

			store.subscribe(() => {
				throw new Error("bad subscriber");
			});
			store.subscribe((e) => goodEvents.push(e));

			await store.tasks.insert(makeTask("1"));

			expect(goodEvents).toHaveLength(2);
			expect(store.tasks.data.has("1")).toBe(true);
		});

		test("subscriber onError receives the thrown error and event", async () => {
			const store = createTestStore({
				tasks: taskCollection(),
			});
			const errors: Array<{ error: unknown; event: StoreSubscribeEvent }> = [];

			store.subscribe(
				() => {
					throw new Error("bad subscriber");
				},
				{
					onError(error, event) {
						errors.push({ error, event });
					},
				},
			);

			await store.tasks.insert(makeTask("1"));

			expect(errors).toHaveLength(2);
			expect((errors[0]?.error as Error).message).toBe("bad subscriber");
			expect(errors[0]?.event.phase).toBe("optimistic");
			expect(errors[1]?.event.phase).toBe("commit");
		});

		test("multiple subscribers all notified", async () => {
			const store = createTestStore({
				tasks: taskCollection(),
			});
			const events1: StoreSubscribeEvent[] = [];
			const events2: StoreSubscribeEvent[] = [];

			store.subscribe((e) => events1.push(e));
			store.subscribe((e) => events2.push(e));

			await store.tasks.insert(makeTask("1"));

			expect(events1).toHaveLength(2);
			expect(events2).toHaveLength(2);
		});

		test("notifies optimistic synchronously, commit after persister", async () => {
			let resolveGate!: () => void;
			const gate = new Promise<void>((r) => {
				resolveGate = r;
			});
			const store = createTestStore(
				{
					tasks: taskCollection(),
				},
				async () => {
					await gate;
				},
			);
			const events: StoreSubscribeEvent[] = [];
			store.subscribe((e) => events.push(e));

			const promise = store.tasks.insert(makeTask("1"));

			expect(events.length).toBe(1);
			expect(events[0]?.phase).toBe("optimistic");

			resolveGate();
			await promise;

			expect(events.length).toBe(2);
			expect(events[1]?.phase).toBe("commit");
		});
	});

	describe("persister", () => {
		test("commits mutation after synchronous persister", async () => {
			const seen: string[] = [];
			const store = createTestStore(
				{
					tasks: taskCollection(),
				},
				(ctx) => {
					seen.push(ctx.mutations[0]?.op ?? "missing");
				},
			);

			await store.tasks.insert(makeTask("1"));
			expect(seen).toEqual(["insert"]);
		});

		test("persister receives collection-tagged event", async () => {
			const collections: string[] = [];
			const store = createTestStore(
				{
					tasks: taskCollection(),
					notes: noteCollection(),
				},
				(ctx) => {
					const mutation = ctx.mutations[0];
					if (mutation) collections.push(mutation.collection);
				},
			);

			await store.tasks.insert(makeTask("1"));
			await store.notes.insert(makeNote("n1"));

			expect(collections).toEqual(["tasks", "notes"]);
		});

		test("commits mutation after async persister resolves", async () => {
			let persisterRan = false;
			const store = createTestStore(
				{
					tasks: taskCollection(),
				},
				async () => {
					await new Promise((r) => setTimeout(r, 10));
					persisterRan = true;
				},
			);

			const task = makeTask("1");
			const promise = store.tasks.insert(task);

			expect(store.tasks.data.has("1")).toBe(true);
			expect(persisterRan).toBe(false);

			await promise;
			expect(persisterRan).toBe(true);
		});

		test("aborted mutation is rolled back and rejects with AbortError", async () => {
			const events: StoreSubscribeEvent[] = [];
			const store = createTestStore(
				{
					tasks: taskCollection(),
				},
				(ctx) => {
					ctx.abort("denied");
				},
			);
			store.subscribe((e) => events.push(e));

			await expect(store.tasks.insert(makeTask("1"))).rejects.toBeInstanceOf(
				AbortError,
			);
			expect(store.tasks.data.has("1")).toBe(false);

			const rollback = events.find((e) => e.phase === "rollback");
			expect(rollback).toBeDefined();
			expect(rollback?.phase === "rollback" && rollback?.reason).toBeInstanceOf(
				AbortError,
			);
			if (rollback?.phase === "rollback") {
				expect((rollback.reason as AbortError).reason).toBe("denied");
			}
		});

		test("persister error rolls back mutation and rejects with the error", async () => {
			const customErr = new Error("custom");
			const store = createTestStore(
				{
					tasks: taskCollection(),
				},
				() => {
					throw customErr;
				},
			);

			await expect(store.tasks.insert(makeTask("1"))).rejects.toBe(customErr);
			expect(store.tasks.data.has("1")).toBe(false);
		});
	});

	describe("mutation ordering", () => {
		test("second mutation waits for first to complete", async () => {
			const order: string[] = [];
			let resolveFirst!: () => void;
			const firstGate = new Promise<void>((r) => {
				resolveFirst = r;
			});
			let resolveSecond!: () => void;
			const secondGate = new Promise<void>((r) => {
				resolveSecond = r;
			});
			const store = createTestStore(
				{
					tasks: taskCollection(),
				},
				async (ctx) => {
					const id = ctx.mutations[0]?.id ?? "other";
					order.push(`start:${id}`);
					if (id === "1") await firstGate;
					if (id === "2") await secondGate;
					order.push(`end:${id}`);
				},
			);

			const p1 = store.tasks.insert(makeTask("1"));
			const p2 = store.tasks.insert(makeTask("2"));

			expect(store.tasks.data.has("1")).toBe(true);
			expect(store.tasks.data.has("2")).toBe(true);
			expect(order).toEqual(["start:1"]);

			resolveFirst();
			await p1;
			expect(order).toEqual(["start:1", "end:1", "start:2"]);

			resolveSecond();
			await p2;
			expect(order).toEqual(["start:1", "end:1", "start:2", "end:2"]);
		});

		test("mutations share a single serial queue across collections", async () => {
			const order: string[] = [];
			let resolveGate!: () => void;
			const gate = new Promise<void>((r) => {
				resolveGate = r;
			});
			const store = createTestStore(
				{
					tasks: taskCollection(),
					notes: noteCollection(),
				},
				async (ctx) => {
					const col = ctx.mutations[0]?.collection ?? "unknown";
					if (col === "tasks") await gate;
					order.push(col);
				},
			);

			const p1 = store.tasks.insert(makeTask("1"));
			const p2 = store.notes.insert(makeNote("n1"));

			// notes is blocked by tasks in the shared queue
			expect(order).toEqual([]);

			resolveGate();
			await Promise.all([p1, p2]);
			expect(order).toEqual(["tasks", "notes"]);
		});
	});

	describe("rollback & cascade", () => {
		test("failed insert does not affect independent insert", async () => {
			const store = createTestStore(
				{
					tasks: taskCollection(),
				},
				async (ctx) => {
					await Promise.resolve();
					if (
						ctx.mutations.some(
							(mutation) => mutation.op === "insert" && mutation.id === "A",
						)
					) {
						ctx.abort("fail A");
					}
				},
			);

			const pA = store.tasks.insert(makeTask("A"));
			const pB = store.tasks.insert(makeTask("B"));

			expect(store.tasks.data.has("A")).toBe(true);
			expect(store.tasks.data.has("B")).toBe(true);

			await expect(pA).rejects.toBeInstanceOf(AbortError);
			await pB;

			expect(store.tasks.data.has("A")).toBe(false);
			expect(store.tasks.data.has("B")).toBe(true);
		});

		test("failed mutation does not affect unrelated update", async () => {
			const CountTaskSchema = z.object({
				id: z.string(),
				title: z.string(),
				status: z.string(),
				count: z.number(),
			});
			type CountTask = {
				id: string;
				title: string;
				status: string;
				count: number;
			};
			const initial: CountTask = {
				id: "B",
				title: "Task B",
				status: "todo",
				count: 0,
			};
			const store = createTestStore(
				{
					tasks: collection({
						schema: CountTaskSchema,
						initial: [initial],
					}),
				},
				async (ctx) => {
					await Promise.resolve();
					if (
						ctx.mutations.some(
							(mutation) => mutation.op === "insert" && mutation.id === "A",
						)
					)
						ctx.abort("fail A");
				},
			);

			const pA = store.tasks.insert({
				id: "A",
				title: "Task A",
				status: "todo",
				count: 0,
			});
			const pB = store.tasks.update("B" as string, {
				count: initial.count + 1,
			});

			await expect(pA).rejects.toBeInstanceOf(AbortError);
			await pB;

			expect((store.tasks.data.get("B") as CountTask | undefined)?.count).toBe(
				1,
			);
		});

		test("later update cannot depend on an optimistic insert", async () => {
			const events: StoreSubscribeEvent[] = [];
			const store = createTestStore(
				{
					tasks: taskCollection(),
				},
				async (ctx) => {
					await Promise.resolve();
					if (
						ctx.mutations.some(
							(mutation) => mutation.op === "insert" && mutation.id === "A",
						)
					)
						ctx.abort("fail A");
				},
			);
			store.subscribe((e) => events.push(e));

			const pInsert = store.tasks.insert(makeTask("A"));
			const pUpdate = store.tasks.update("A" as string, { status: "done" });

			const [rInsert, rUpdate] = await Promise.allSettled([pInsert, pUpdate]);
			expect(rInsert.status).toBe("rejected");
			expect(rUpdate.status).toBe("rejected");
			expect((rUpdate as PromiseRejectedResult).reason).toBeInstanceOf(Error);
			expect((rUpdate as PromiseRejectedResult).reason.message).toContain(
				"does not exist",
			);
			expect(store.tasks.data.has("A")).toBe(false);

			const rollbacks = events.filter((e) => e.phase === "rollback");
			expect(rollbacks.length).toBe(1);
		});

		test("later update fails locally instead of inheriting upstream error", async () => {
			const store = createTestStore(
				{
					tasks: taskCollection(),
				},
				async (ctx) => {
					await Promise.resolve();
					if (
						ctx.mutations.some(
							(mutation) => mutation.op === "insert" && mutation.id === "A",
						)
					)
						ctx.abort("upstream");
				},
			);

			const pInsert = store.tasks.insert(makeTask("A"));
			const pUpdate = store.tasks.update("A" as string, { status: "done" });

			let insertErr: unknown;
			let updateErr: unknown;
			try {
				await pInsert;
			} catch (e) {
				insertErr = e;
			}
			try {
				await pUpdate;
			} catch (e) {
				updateErr = e;
			}

			expect(insertErr).toBeInstanceOf(AbortError);
			expect(updateErr).toBeInstanceOf(Error);
			expect((updateErr as Error).message).toContain("does not exist");
		});

		test("batch touching a failed record is rejected as a whole", async () => {
			const store = createTestStore(
				{
					tasks: taskCollection(),
				},
				async (ctx) => {
					await Promise.resolve();
					if (
						ctx.mutations.some(
							(mutation) => mutation.op === "insert" && mutation.id === "A",
						)
					)
						ctx.abort("upstream");
				},
			);

			const pInsert = store.tasks.insert(makeTask("A"));
			const pBatch = store.batch((tx) => {
				tx.tasks.update("A" as string, { status: "done" });
				tx.tasks.insert(makeTask("B"));
			});

			const [insertResult, batchResult] = await Promise.allSettled([
				pInsert,
				pBatch,
			]);

			expect(insertResult.status).toBe("rejected");
			expect(batchResult.status).toBe("rejected");
			expect(store.tasks.data.has("A")).toBe(false);
			expect(store.tasks.data.has("B")).toBe(false);
		});
	});

	describe("batch", () => {
		test("single-collection batch: ops all appear in data", async () => {
			const store = createTestStore({ tasks: taskCollection([makeTask("1")]) });

			await store.batch((tx) => {
				tx.tasks.insert(makeTask("2"));
				tx.tasks.insert(makeTask("3"));
				tx.tasks.update("1", { status: "done" });
			});

			expect(store.tasks.data.size).toBe(3);
			expect(store.tasks.data.get("1")?.status).toBe("done");
			expect(store.tasks.data.has("2")).toBe(true);
			expect(store.tasks.data.has("3")).toBe(true);
		});

		test("cross-collection batch: atomic commit across collections", async () => {
			const store = createTestStore({
				tasks: taskCollection([makeTask("1")]),
				notes: noteCollection(),
			});

			await store.batch((tx) => {
				tx.tasks.update("1", { status: "done" });
				tx.notes.insert(makeNote("n1"));
			});

			expect(store.tasks.data.get("1")?.status).toBe("done");
			expect(store.notes.data.has("n1")).toBe(true);
		});

		test("cross-collection batch: atomic rollback on persister abort", async () => {
			const store = createTestStore(
				{
					tasks: taskCollection([makeTask("1")]),
					notes: noteCollection(),
				},
				() => {
					throw new Error("fail");
				},
			);

			await expect(
				store.batch((tx) => {
					tx.tasks.update("1", { status: "done" });
					tx.notes.insert(makeNote("n1"));
				}),
			).rejects.toThrow("fail");

			// Both rolled back
			expect(store.tasks.data.get("1")?.status).toBe("todo");
			expect(store.notes.data.has("n1")).toBe(false);
		});

		test("persister receives single batch event with all mutations", async () => {
			const allMutations: ReadonlyArray<StoreMutation>[] = [];
			const store = createTestStore(
				{
					tasks: taskCollection(),
					notes: noteCollection(),
				},
				(ctx) => {
					allMutations.push(ctx.mutations);
				},
			);

			await store.batch((tx) => {
				tx.tasks.insert(makeTask("1"));
				tx.notes.insert(makeNote("n1"));
			});

			expect(allMutations).toHaveLength(1);
			expect(allMutations[0]).toHaveLength(2);
			expect(allMutations[0]?.[0]?.collection).toBe("tasks");
			expect(allMutations[0]?.[1]?.collection).toBe("notes");
		});

		test("subscriber receives optimistic immediately, commit after persister", async () => {
			let resolveGate!: () => void;
			const gate = new Promise<void>((r) => {
				resolveGate = r;
			});
			const store = createTestStore(
				{
					tasks: taskCollection(),
				},
				async () => {
					await gate;
				},
			);
			const events: StoreSubscribeEvent[] = [];
			store.subscribe((e) => events.push(e));

			const promise = store.batch((tx) => {
				tx.tasks.insert(makeTask("1"));
				tx.tasks.insert(makeTask("2"));
			});

			expect(events).toHaveLength(1);
			expect(events[0]?.phase).toBe("optimistic");
			expect(events[0]?.mutations).toHaveLength(2);
			expect(store.tasks.data.size).toBe(2);

			resolveGate();
			await promise;

			expect(events).toHaveLength(2);
			expect(events[1]?.phase).toBe("commit");
		});

		test("tx.insert then tx.update on same ID", async () => {
			const store = createTestStore({
				tasks: taskCollection(),
			});

			await store.batch((tx) => {
				tx.tasks.insert(makeTask("1"));
				tx.tasks.update("1", { status: "done" });
			});

			expect(store.tasks.data.get("1")?.status).toBe("done");
		});

		test("batch data reads committed state and prior mutations", async () => {
			const store = createTestStore({
				tasks: taskCollection([makeTask("1")]),
			});

			await store.batch((tx) => {
				expect(tx.tasks.data.size).toBe(1);
				expect([...tx.tasks.data.keys()]).toEqual(["1"]);
				expect(tx.tasks.data.has("1")).toBe(true);
				expect(tx.tasks.data.get("1")?.status).toBe("todo");

				tx.tasks.update("1", { status: "done" });
				expect(tx.tasks.data.has("1")).toBe(true);
				expect(tx.tasks.data.get("1")?.status).toBe("done");

				tx.tasks.insert(makeTask("2"));
				expect(tx.tasks.data.size).toBe(2);
				expect([...tx.tasks.data.values()].map((task) => task.id)).toEqual([
					"1",
					"2",
				]);
				expect(tx.tasks.data.has("2")).toBe(true);
				expect(tx.tasks.data.get("2")?.title).toBe("Task 2");
			});

			expect(store.tasks.data.get("1")?.status).toBe("done");
			expect(store.tasks.data.get("2")?.title).toBe("Task 2");
		});

		test("batch data excludes earlier queued optimistic mutations", async () => {
			let resolveGate!: () => void;
			const gate = new Promise<void>((r) => {
				resolveGate = r;
			});
			const store = createTestStore(
				{
					tasks: taskCollection(),
				},
				async () => {
					await gate;
				},
			);

			const pendingInsert = store.tasks.insert(makeTask("1"));
			expect(store.tasks.data.has("1")).toBe(true);

			const batchPromise = store.batch((tx) => {
				expect(tx.tasks.data.has("1")).toBe(false);
				expect(tx.tasks.data.get("1")).toBeUndefined();

				tx.tasks.insert(makeTask("2"));
				expect(tx.tasks.data.has("2")).toBe(true);
				expect([...tx.tasks.data.keys()]).toEqual(["2"]);
			});

			resolveGate();
			await Promise.all([pendingInsert, batchPromise]);

			expect(store.tasks.data.has("1")).toBe(true);
			expect(store.tasks.data.has("2")).toBe(true);
		});

		test("tx.insert then tx.remove on same ID", async () => {
			const store = createTestStore({
				tasks: taskCollection(),
			});

			await store.batch((tx) => {
				tx.tasks.insert(makeTask("1"));
				tx.tasks.remove("1");
			});

			expect(store.tasks.data.has("1")).toBe(false);
		});

		test("invalid mutation in batch rejects", async () => {
			const store = createTestStore({
				tasks: taskCollection(),
			});

			await expect(
				store.batch((tx) => {
					tx.tasks.update("nope", { status: "done" });
				}),
			).rejects.toThrow("does not exist");

			expect(store.tasks.data.size).toBe(0);
		});

		test("exception in batch callback rejects and prevents enqueue", async () => {
			let persisterCalled = false;
			const events: StoreSubscribeEvent[] = [];
			const store = createTestStore(
				{
					tasks: taskCollection(),
				},
				() => {
					persisterCalled = true;
				},
			);
			store.subscribe((event) => events.push(event));

			await expect(
				store.batch(() => {
					throw new Error("user error");
				}),
			).rejects.toThrow("user error");

			expect(persisterCalled).toBe(false);
			expect(events).toEqual([]);
			expect(store.tasks.data.size).toBe(0);
		});

		test("empty batch resolves without triggering persister", async () => {
			let persisterCalled = false;
			const store = createTestStore(
				{
					tasks: taskCollection(),
				},
				() => {
					persisterCalled = true;
				},
			);

			await store.batch(() => {});

			expect(persisterCalled).toBe(false);
		});

		test("batch interacts correctly with queue ordering", async () => {
			const order: string[] = [];
			const store = createTestStore(
				{
					tasks: taskCollection(),
				},
				async (ctx) => {
					order.push(ctx.mutations.length === 1 ? "single" : "batch");
					await Promise.resolve();
				},
			);

			const p1 = store.tasks.insert(makeTask("1"));
			const pBatch = store.batch((tx) => {
				tx.tasks.insert(makeTask("2"));
				tx.tasks.insert(makeTask("3"));
			});
			const p3 = store.tasks.insert(makeTask("4"));

			await Promise.all([p1, pBatch, p3]);

			expect(order).toEqual(["single", "batch", "single"]);
			expect(store.tasks.data.size).toBe(4);
		});

		test("cascade: later intent depending on batch insert is cascaded", async () => {
			const store = createTestStore(
				{
					tasks: taskCollection(),
				},
				async (ctx) => {
					await Promise.resolve();
					if (
						ctx.mutations.some(
							(mutation) => mutation.op === "insert" && mutation.id === "A",
						)
					)
						throw new Error("batch fail");
				},
			);

			const pBatch = store.batch((tx) => {
				tx.tasks.insert(makeTask("A"));
			});
			const pUpdate = store.tasks.update("A" as string, { status: "done" });

			const [rBatch, rUpdate] = await Promise.allSettled([pBatch, pUpdate]);
			expect(rBatch.status).toBe("rejected");
			expect(rUpdate.status).toBe("rejected");
			expect(store.tasks.data.has("A")).toBe(false);
		});

		test("batch reads do not depend on earlier optimistic state", async () => {
			const store = createTestStore(
				{
					tasks: taskCollection([makeTask("A"), makeTask("B")]),
				},
				async (ctx) => {
					await Promise.resolve();
					if (
						ctx.mutations.some(
							(mutation) => mutation.op === "update" && mutation.id === "A",
						)
					)
						ctx.abort("fail A");
				},
			);

			const pUpdateA = store.tasks.update("A", { status: "done" });
			const pBatch = store.batch((tx) => {
				if (tx.tasks.data.get("A")?.status === "done") {
					tx.tasks.update("B", { status: "done" });
				}
			});

			expect(store.tasks.data.get("A")?.status).toBe("done");
			expect(store.tasks.data.get("B")?.status).toBe("todo");

			const [rUpdateA, rBatch] = await Promise.allSettled([pUpdateA, pBatch]);
			expect(rUpdateA.status).toBe("rejected");
			expect(rBatch.status).toBe("fulfilled");
			expect(store.tasks.data.get("A")?.status).toBe("todo");
			expect(store.tasks.data.get("B")?.status).toBe("todo");
		});

		test("batch schema validation per-collection rejects", async () => {
			const store = createTestStore({
				tasks: taskCollection(),
			});

			await expect(
				store.batch((tx) => {
					tx.tasks.insert({ id: "1", title: "", status: "todo" });
				}),
			).rejects.toBeInstanceOf(SchemaError);

			expect(store.tasks.data.size).toBe(0);
		});

		test("batch replace: remove+insert same ID is atomic in optimistic view", async () => {
			let resolveGate!: () => void;
			const gate = new Promise<void>((r) => {
				resolveGate = r;
			});
			const store = createTestStore(
				{
					tasks: taskCollection([makeTask("1", "old")]),
				},
				async () => {
					await gate;
				},
			);

			const promise = store.batch((tx) => {
				tx.tasks.remove("1");
				tx.tasks.insert(makeTask("1", "new"));
			});

			// Optimistic view: old record gone, new record visible atomically
			expect(store.tasks.data.has("1")).toBe(true);
			expect(store.tasks.data.get("1")?.title).toBe("new");

			resolveGate();
			await promise;

			expect(store.tasks.data.get("1")?.title).toBe("new");
		});
	});

	describe("dispose", () => {
		test("rejects pending mutation promises with DisposedError", async () => {
			let resolveGate!: () => void;
			const gate = new Promise<void>((r) => {
				resolveGate = r;
			});
			const store = createTestStore(
				{
					tasks: taskCollection(),
				},
				async () => {
					await gate;
				},
			);

			const promise = store.tasks.insert(makeTask("1"));
			store.dispose();

			await expect(promise).rejects.toBeInstanceOf(DisposedError);
			resolveGate();
		});

		test("all mutations reject with DisposedError after dispose", async () => {
			const store = createTestStore({
				tasks: taskCollection([makeTask("1")]),
			});
			store.dispose();

			await expect(store.tasks.insert(makeTask("2"))).rejects.toBeInstanceOf(
				DisposedError,
			);
			await expect(
				store.tasks.update("1", { status: "done" }),
			).rejects.toBeInstanceOf(DisposedError);
			await expect(store.tasks.remove("1")).rejects.toBeInstanceOf(
				DisposedError,
			);
			await expect(
				store.batch((tx) => {
					tx.tasks.insert(makeTask("3"));
				}),
			).rejects.toBeInstanceOf(DisposedError);
		});

		test("clears all collection data", () => {
			const store = createTestStore({
				tasks: taskCollection([makeTask("1"), makeTask("2")]),
				notes: noteCollection([makeNote("n1")]),
			});

			store.dispose();

			expect(store.tasks.data.size).toBe(0);
			expect(store.notes.data.size).toBe(0);
		});

		test("multiple pending mutations all rejected", async () => {
			let resolveGate!: () => void;
			const gate = new Promise<void>((r) => {
				resolveGate = r;
			});
			const store = createTestStore(
				{
					tasks: taskCollection(),
				},
				async () => {
					await gate;
				},
			);

			const p1 = store.tasks.insert(makeTask("1"));
			const p2 = store.tasks.insert(makeTask("2"));
			const p3 = store.tasks.insert(makeTask("3"));

			store.dispose();

			const results = await Promise.allSettled([p1, p2, p3]);
			for (const result of results) {
				expect(result.status).toBe("rejected");
				expect((result as PromiseRejectedResult).reason).toBeInstanceOf(
					DisposedError,
				);
			}
			resolveGate();
		});
	});
});
