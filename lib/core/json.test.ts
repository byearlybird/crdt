import { describe, expect, test } from "bun:test";
import { assertJsonValue, canonicalStringify } from "./json";

describe("JSON values", () => {
  test("canonicalizes object keys recursively", () => {
    expect(canonicalStringify({ b: 1, a: { d: 2, c: 3 } })).toBe('{"a":{"c":3,"d":2},"b":1}');
  });

  test("rejects non-JSON and circular values", () => {
    expect(() => assertJsonValue(undefined)).toThrow("Invalid JSON value");
    expect(() => assertJsonValue(Number.NaN)).toThrow("Invalid JSON value");
    expect(() => assertJsonValue(new Date())).toThrow("Invalid JSON object");

    const circular: Record<string, unknown> = {};
    circular["self"] = circular;
    expect(() => assertJsonValue(circular)).toThrow("Circular JSON value");
  });
});
