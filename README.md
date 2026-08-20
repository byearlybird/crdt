# Starling

Conflict-free replicated state for JavaScript. Bring your own reactivity.

Starling is a CRDT (conflict-free replicated data type) store for distributed data. It resolves concurrent top-level field changes with Last-Write-Wins semantics and a replica-aware hybrid logical clock, while leaving persistence and UI reactivity to adapters.

## Installation

```bash
npm install @byearlybird/starling
# or
pnpm add @byearlybird/starling
# or
bun add @byearlybird/starling
```

Requires TypeScript 5 or higher.

## Quick Example

```typescript
import { createStore, define } from "@byearlybird/starling";
import { z } from "zod";

const userSchema = z.object({
  id: z.string(),
  name: z.string(),
});

const store = createStore(
  {
    users: define(userSchema, (data) => data.id),
  },
  { replicaId: "device-a" },
);

store.put("users", { id: "1", name: "Alice" });
const user = store.get("users", "1"); // { id: "1", name: "Alice" }
```

## Features

- **CRDT-based**: Automatic conflict resolution with Last-Write-Wins semantics
- **Replica-aware**: Stable replica identity provides deterministic concurrent ordering
- **Fast and synchronous**: All operations are in-memory and synchronous
- **Framework agnostic**: Works with React, Vue, Svelte, or vanilla JS
- **Type-safe**: Full TypeScript support with type inference
- **Schema validation**: Works with Zod, Valibot, ArkType, and more
- **Merge snapshots**: Sync data between devices or users easily
- **Change events**: Listen to data changes and integrate with your reactive system

## Basic Usage

### Creating a Store

A store holds one or more collections. Each collection has a schema that defines what data it can store.

```typescript
import { createStore, define } from "@byearlybird/starling";
import { z } from "zod";

const store = createStore(
  {
    users: define(
      z.object({
        id: z.string(),
        name: z.string(),
        email: z.string().optional(),
      }),
      (data) => data.id,
    ),
    notes: define(
      z.object({
        id: z.string(),
        content: z.string(),
      }),
      (data) => data.id,
    ),
  },
  { replicaId: "device-a" },
);
```

The replica ID must be stable for a persisted installation and unique among replicas that sync.

### Adding Documents

Add or update items using `put()`. It updates fields produced by the schema; omitted fields carry no deletion intent and remain unchanged:

```typescript
store.put("users", {
  id: "1",
  name: "Alice",
  email: "alice@example.com",
});
```

Or use `transact()` for atomic multi-collection operations:

```typescript
store.transact((tx) => {
  tx.put("users", { id: "1", name: "Alice", email: "alice@example.com" });
  tx.put("notes", { id: "n1", content: "Hello" });
});
```

### Updating Documents

Update existing items using `patch()`:

```typescript
store.patch("users", "1", {
  email: "newemail@example.com",
});
```

### Removing Documents

Remove items using `remove()`:

```typescript
store.remove("users", "1");
```

Deleted IDs remain tombstoned and cannot be reused. Create a new ID when recreating a record.

### Reading Data

Read data directly from the store:

```typescript
// Get a single item
const user = store.get("users", "1");

// Get all items as an array
const allUsers = store.list("users");

// You can easily derive other operations:
const userIds = allUsers.map((u) => u.id);
const hasUser = allUsers.some((u) => u.id === "1");
```

### Listening to Changes

Subscribe to changes with `subscribe()`:

```typescript
const unsubscribe = store.subscribe((event) => {
  if (!event.users) return;

  console.log("Users collection changed:", event);
  const allUsers = store.list("users");
});

// Omit filtering to handle every collection.
store.subscribe((event) => {
  console.log("Store changed:", event);
});

// Later, unsubscribe
unsubscribe();
```

## Merging Data

Starling's core feature is conflict-free merging. When data changes in multiple places, Starling automatically resolves conflicts using timestamps.

Merge snapshots directly:

```typescript
// Get current state as a snapshot
const snapshot = store.getState();

// Send to server or save locally
await sendToServer(snapshot);

// Later, merge a snapshot from another source
const remoteSnapshot = await fetchFromServer();
store.merge(remoteSnapshot);
```

Starling automatically resolves conflicts. If the same field was changed in both places, it keeps the change with the newer timestamp (Last-Write-Wins).

Snapshots are versioned and validated during `merge()`. Store values must be JSON-compatible.

> [!WARNING]
> Snapshot format version 1 uses replica-aware stamps and is not compatible with snapshots created
> by earlier nonce-based releases. Existing persisted state must be migrated or cleared before
> upgrading; incompatible snapshots are rejected rather than merged ambiguously.

## Reactivity Integration

Starling is framework-agnostic. Use `subscribe()` to integrate with your reactive system:

### React with TanStack Query

```typescript
import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

function useUsers() {
  const queryClient = useQueryClient();

  useEffect(() => {
    return store.subscribe((event) => {
      if (event.users) {
        void queryClient.invalidateQueries({ queryKey: ["users"] });
      }
    });
  }, []);

  return useQuery({
    queryKey: ["users"],
    queryFn: () => store.list("users"),
  });
}
```

### React with useSyncExternalStore

```typescript
import { useSyncExternalStore } from "react";

function useUsers() {
  return useSyncExternalStore(
    (callback) =>
      store.subscribe((event) => {
        if (event.users) callback();
      }),
    () => store.list("users"),
  );
}
```

### Svelte

```typescript
import { writable } from "svelte/store";

const users = writable(store.list("users"));
store.subscribe((event) => {
  if (event.users) users.set(store.list("users"));
});
```

### Vue

```typescript
import { ref } from "vue";

const users = ref(store.list("users"));
store.subscribe((event) => {
  if (event.users) users.value = store.list("users");
});
```

## Schema Support

Starling works with any library that follows the [Standard Schema](https://github.com/standard-schema/spec) specification. This includes:

- **Zod** - Most popular schema library
- **Valibot** - Lightweight alternative
- **ArkType** - TypeScript-first schemas

You can use any of these to define your data shapes. Starling will validate your data and give you full TypeScript types.

```typescript
import { z } from "zod";
// or
import * as v from "valibot";
// or
import { type } from "arktype";

// All of these work the same way
const schema = z.object({ id: z.string(), name: z.string() });
// or
const schema = v.object({ id: v.string(), name: v.string() });
// or
const schema = type({ id: "string", name: "string" });
```

## API Overview

### Main Exports

- `createStore(config, { replicaId })` - Creates a new store with a stable replica identity
- `define(schema, getId)` - Defines a validated collection

### Store Methods

- `get(collection, id)` - Get a document by ID from a collection
- `list(collection)` - Get all documents as an array from a collection
- `put(collection, data)` - Upsert schema-produced fields on an active document
- `patch(collection, id, data)` - Update top-level fields on an existing document
- `remove(collection, id)` - Remove a document
- `transact(callback)` - Execute synchronous operations atomically
- `subscribe(callback)` - Subscribe to all collection changes
- `getState()` - Get an ownership-safe, versioned snapshot
- `merge(snapshot)` - Validate and merge an untrusted snapshot

For full type definitions, see the TypeScript types exported from the package.

## Package structure

- **`lib/core/`** – Internal CRDT primitives: replica-aware clocks, field atoms, tombstones, and merge rules.
- **`lib/store/`** – Public Store API plus the pure change/merge kernel.
- **`lib/persisters/`** – IndexedDB persistence and cross-tab syncing.
- **`lib/emitter/`** – Internal change event handling.

## Development

```bash
# Install dependencies
bun install

# Build the library
bun run build

# Run tests
bun test

# Watch mode for development
bun run dev
```
