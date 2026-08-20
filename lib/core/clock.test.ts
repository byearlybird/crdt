import { describe, expect, test } from "bun:test";
import { advanceClock, asStamp, createClock, makeStamp, parseStamp } from "./clock";

describe("advanceClock", () => {
  test("advances against greater, equal, and smaller wall times", () => {
    expect(advanceClock({ ms: 1000, seq: 5 }, { ms: 2000, seq: 3 })).toEqual({
      ms: 2000,
      seq: 3,
    });
    expect(advanceClock({ ms: 1000, seq: 5 }, { ms: 1000, seq: 10 })).toEqual({
      ms: 1000,
      seq: 11,
    });
    expect(advanceClock({ ms: 1000, seq: 5 }, { ms: 500, seq: 10 })).toEqual({
      ms: 1000,
      seq: 6,
    });
  });
});

describe("makeStamp", () => {
  test("encodes time, sequence, and stable replica identity", () => {
    expect(String(makeStamp(255, 15, "device-a"))).toBe("0000000000ff@00000f@device-a");
    expect(makeStamp(255, 15, "device-a")).toBe(makeStamp(255, 15, "device-a"));
    expect(makeStamp(255, 15, "device-a")).not.toBe(makeStamp(255, 15, "device-b"));
  });

  test("rejects invalid components", () => {
    expect(() => makeStamp(-1, 0, "device-a")).toThrow(RangeError);
    expect(() => makeStamp(0, -1, "device-a")).toThrow(RangeError);
    expect(() => makeStamp(0, 0, "device a")).toThrow("Invalid replica ID");
  });
});

describe("createClock", () => {
  test("ticks monotonically when wall time does not advance", () => {
    const clock = createClock("device-a", { now: () => 1000 });

    expect(parseStamp(clock.tick())).toMatchObject({ ms: 1000, seq: 0 });
    expect(parseStamp(clock.tick())).toMatchObject({ ms: 1000, seq: 1 });
  });

  test("observes remote time before issuing another local stamp", () => {
    const clock = createClock("device-a", { now: () => 1000 });
    clock.observe(makeStamp(2000, 7, "device-b"));

    const next = clock.tick();

    expect(parseStamp(next)).toEqual({ ms: 2000, seq: 8, replicaId: "device-a" });
  });

  test("uses replica identity as a deterministic concurrent tie-breaker", () => {
    const a = createClock("device-a", { now: () => 1000 }).tick();
    const b = createClock("device-b", { now: () => 1000 }).tick();

    expect(a < b).toBe(true);
  });
});

describe("asStamp", () => {
  test("validates untrusted stamp strings", () => {
    const valid = "0000000003e8@000000@device-a";
    expect(String(asStamp(valid))).toBe(valid);
    expect(() => asStamp("abc")).toThrow("Invalid stamp");
    expect(() => asStamp("0000000003e8@000000@device a")).toThrow("Invalid stamp");
  });
});
