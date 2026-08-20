# Store and CRDT Design Contract

Starling exposes a typed store backed by a small CRDT merge kernel. The store is the public
abstraction; atoms, clocks, and merge helpers exist to implement it.

## Store semantics

- A store is created with a stable replica ID.
- `put` upserts the fields produced by the collection schema. Fields omitted by the schema carry
  no deletion intent and leave existing fields unchanged.
- `patch` updates top-level fields only. Nested objects are atomic field values.
- `remove` permanently tombstones a document ID. A tombstone cannot be revived, including later
  in the same transaction.
- Transactions are synchronous, provide read-your-own-writes, and commit atomically.
- Store documents and snapshots contain only JSON-compatible values.

## Kernel constraints

- Local writes and transactional writes use the same change-application path.
- Replicated state contains only mergeable collection data. Replica-local clock state is not part
  of a snapshot.
- Merge is commutative, associative, and idempotent for every valid state.
- A clock observes all timestamps in an incoming snapshot before producing another local stamp.
- Missing data means "not included," never "deleted." Deletion is represented by a tombstone.
- Equal stamps with different values are invalid and are rejected rather than resolved by merge
  direction.
- Hashes may optimize synchronization but never determine correctness or integrity.

## Boundaries

- Incoming snapshots are untrusted until their version, shape, stamps, and JSON values are
  validated.
- Returned documents and snapshots never expose mutable references owned by the store.
- Persistence, networking, and framework integrations depend on `subscribe`, `getState`, and
  `merge`; they are adapters rather than kernel responsibilities.
