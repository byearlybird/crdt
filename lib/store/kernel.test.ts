import { describe, expect, test } from "bun:test";
import { atomize, makeStamp, type StoreState } from "../core";
import { applyChange, changedCollections, mergeStoreStates } from "./kernel";

const a1 = makeStamp(1000, 0, "a");
const b1 = makeStamp(1000, 0, "b");
const c1 = makeStamp(2000, 0, "c");

function state(
  documents: StoreState["collections"][string]["documents"] = {},
  tombstones: StoreState["collections"][string]["tombstones"] = {},
): StoreState {
  return {
    version: 1,
    collections: { users: { documents, tombstones } },
  };
}

describe("mergeStoreStates", () => {
  test("is commutative, associative, and idempotent", () => {
    const a = state({ "1": atomize({ name: "Alice", city: "Austin" }, a1) });
    const b = state({ "1": atomize({ name: "Alicia" }, b1) });
    const c = state({ "2": atomize({ name: "Bob" }, c1) }, { "1": c1 });

    expect(mergeStoreStates(a, b)).toEqual(mergeStoreStates(b, a));
    expect(mergeStoreStates(mergeStoreStates(a, b), c)).toEqual(
      mergeStoreStates(a, mergeStoreStates(b, c)),
    );
    expect(mergeStoreStates(a, a)).toBe(a);
  });

  test("retains structural sharing for an identical snapshot", () => {
    const current = state({ "1": atomize({ name: "Alice" }, a1) });

    expect(mergeStoreStates(current, structuredClone(current))).toBe(current);
  });
});

describe("applyChange", () => {
  test("applies writes through state merge", () => {
    const current = state({ "1": atomize({ name: "Alice", city: "Austin" }, a1) });
    const next = applyChange(current, {
      type: "write",
      collection: "users",
      id: "1",
      fields: atomize({ name: "Alicia" }, b1),
    });

    expect(next.collections["users"]?.documents["1"]?.["name"]?.["~val"]).toBe("Alicia");
    expect(next.collections["users"]?.documents["1"]?.["city"]?.["~val"]).toBe("Austin");
    expect(changedCollections(current, next)).toEqual(new Set(["users"]));
  });

  test("represents removal with a permanent tombstone", () => {
    const current = state({ "1": atomize({ name: "Alice" }, a1) });
    const next = applyChange(current, {
      type: "remove",
      collection: "users",
      id: "1",
      stamp: c1,
    });

    expect(next.collections["users"]?.documents["1"]).toBeUndefined();
    expect(next.collections["users"]?.tombstones["1"]).toBe(c1);
  });
});
