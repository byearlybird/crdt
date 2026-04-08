# @byearlybird/starling

An in-memory store with schema-validated collections, optimistic updates, batched writes, and commit or rollback events.

## Concepts

- `collection(...)` defines a collection and its schema.
- `store.batch(...)` enqueues a batch.
- A batch contains one or more mutations: `insert`, `update`, and `remove`.
- The persister receives an event for the batch.
- Subscribers receive optimistic, commit, and rollback events.

## Example

```ts
import { createStore, collection } from "@byearlybird/starling";
import { z } from "zod";

const Task = z.object({
	id: z.string(),
	title: z.string(),
	status: z.enum(["todo", "done"]),
});

const store = createStore({
	collections: {
		tasks: collection({ schema: Task }),
	},
	async persister({ event }) {
		for (const mutation of event.mutations) {
			console.log(mutation.op, mutation.collection, mutation.id);
		}
	},
});

await store.batch((batch) => {
	batch.tasks.insert({ id: "1", title: "Ship rename", status: "todo" });
	batch.tasks.update("1", { status: "done" });
});
```

## Development

```bash
bun test
```
