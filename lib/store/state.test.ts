import { describe, expect, test } from "bun:test";
import { atomize, makeStamp, type StoreState } from "../core";
import { parseStoreState } from "./state";

const stamp = makeStamp(1000, 0, "remote");
const configured = new Set(["users"]);

function validState(): StoreState {
  return {
    version: 1,
    collections: {
      users: {
        documents: { "1": atomize({ id: "1", name: "Alice" }, stamp) },
        tombstones: {},
      },
    },
  };
}

describe("parseStoreState", () => {
  test("validates and owns the returned state", () => {
    const input = validState();
    const parsed = parseStoreState(input, configured);

    expect(parsed).toEqual(input);
    expect(parsed).not.toBe(input);
    expect(parsed.collections["users"]?.documents["1"]).not.toBe(
      input.collections["users"]?.documents["1"],
    );
  });

  test("rejects unsupported versions and unknown collections", () => {
    expect(() => parseStoreState({ version: 2, collections: {} }, configured)).toThrow(
      "Unsupported store state version",
    );
    expect(() =>
      parseStoreState({ version: 1, collections: { notes: validState() } }, configured),
    ).toThrow('Collection "notes" is not configured');
  });

  test("rejects malformed stamps and non-JSON values", () => {
    const malformedStamp = validState() as any;
    malformedStamp.collections.users.documents["1"].name["~ts"] = "bad";
    expect(() => parseStoreState(malformedStamp, configured)).toThrow("Invalid stamp");

    const nonJson = validState() as any;
    nonJson.collections.users.documents["1"].name["~val"] = undefined;
    expect(() => parseStoreState(nonJson, configured)).toThrow("Invalid JSON value");
  });
});
