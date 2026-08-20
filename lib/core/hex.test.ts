import { describe, expect, test } from "bun:test";
import { toHex } from "./hex";

describe("toHex", () => {
  test("converts number to hex string", () => {
    expect(toHex(255, 2)).toBe("ff");
    expect(toHex(16, 2)).toBe("10");
    expect(toHex(0, 2)).toBe("00");
  });

  test("pads hex string to specified length", () => {
    expect(toHex(1, 4)).toBe("0001");
    expect(toHex(255, 6)).toBe("0000ff");
    expect(toHex(4096, 3)).toBe("1000");
  });
});
