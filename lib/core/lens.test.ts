import { describe, expect, test, spyOn } from "bun:test";
import { pack, unpack } from "./atomizer";
import { makeStamp } from "./clock";
import { createReadLens } from "./lens";

const stamp = makeStamp(1000, 0, "test");

describe("createReadLens", () => {
  test("unwraps atoms and returns values", () => {
    const internal = {
      name: pack("Alice", stamp),
      age: pack(30, stamp),
    };
    const lens = createReadLens<{ name: string; age: number }>(internal);

    expect(lens.name).toBe("Alice");
    expect(lens.age).toBe(30);
  });

  test("returns undefined for missing keys", () => {
    const internal = { a: pack(1, stamp) };
    const lens = createReadLens<{ a: number; b?: number }>(internal);

    expect(lens.a).toBe(1);
    expect(lens.b).toBeUndefined();
  });

  test("isolates object values from nested mutations", () => {
    const blob = { theme: "dark", notifications: true };
    const internal = { settings: pack(blob, stamp) };
    const lens = createReadLens<{ settings: typeof blob }>(internal);

    expect(lens.settings).not.toBe(blob);
    expect(lens.settings).toBe(lens.settings);
    expect(lens.settings.theme).toBe("dark");

    lens.settings.theme = "light";
    expect(blob.theme).toBe("dark");
  });

  test("throws when field is not an atom", () => {
    const internal = { raw: "plain" } as any;
    const lens = createReadLens(internal) as any;

    expect(() => lens.raw).toThrow(
      'createReadLens: field "raw" is not an atom. Expected AtomizedDocument<T> with atomized fields only.',
    );
  });

  test("blocks writes via set", () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const internal = { x: pack(1, stamp) };
    const lens = createReadLens<{ x: number }>(internal);

    expect(() => {
      (lens as any).x = 2;
    }).toThrow();
    expect(unpack(internal.x)).toBe(1);
    expect(warn).toHaveBeenCalledWith("Mutations must use the update API.");

    warn.mockRestore();
  });
});
