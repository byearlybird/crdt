import { toHex } from "./hex";

const MS_LENGTH = 12;
const SEQ_LENGTH = 6;
const MAX_MS = 16 ** MS_LENGTH - 1;
const MAX_SEQ = 16 ** SEQ_LENGTH - 1;
const REPLICA_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const STAMP_PATTERN = new RegExp(
  `^([0-9a-f]{${MS_LENGTH}})@([0-9a-f]{${SEQ_LENGTH}})@([A-Za-z0-9_-]{1,128})$`,
  "i",
);

export type ClockState = {
  ms: number;
  seq: number;
};

export type Clock = {
  tick(): Stamp;
  observe(stamp: Stamp): void;
  readonly latestStamp: Stamp;
};

export type ClockOptions = {
  now?: () => number;
  seed?: Stamp;
};

/** Lexicographically sortable HLC timestamp encoding (ms, sequence, replica ID). */
export type Stamp = string & { readonly __brand: "Stamp" };

export function createClock(replicaId: string, options: ClockOptions = {}): Clock {
  assertReplicaId(replicaId);
  const now = options.now ?? Date.now;
  let state: ClockState = options.seed ? parseStamp(options.seed) : { ms: 0, seq: 0 };

  return {
    tick() {
      const currentMs = now();
      state =
        currentMs > state.ms ? { ms: currentMs, seq: 0 } : { ms: state.ms, seq: state.seq + 1 };
      return makeStamp(state.ms, state.seq, replicaId);
    },

    observe(stamp) {
      const observed = parseStamp(stamp);
      if (observed.ms > state.ms) {
        state = { ms: observed.ms, seq: observed.seq };
      } else if (observed.ms === state.ms && observed.seq > state.seq) {
        state = { ms: state.ms, seq: observed.seq };
      }
    },

    get latestStamp() {
      return makeStamp(state.ms, state.seq, replicaId);
    },
  };
}

export function advanceClock(current: ClockState, next: ClockState): ClockState {
  if (next.ms > current.ms) {
    return { ms: next.ms, seq: next.seq };
  }
  if (next.ms === current.ms) {
    return { ms: current.ms, seq: Math.max(current.seq, next.seq) + 1 };
  }
  return { ms: current.ms, seq: current.seq + 1 };
}

export function makeStamp(ms: number, seq: number, replicaId: string): Stamp {
  assertIntegerInRange("milliseconds", ms, MAX_MS);
  assertIntegerInRange("sequence", seq, MAX_SEQ);
  assertReplicaId(replicaId);
  return `${toHex(ms, MS_LENGTH)}@${toHex(seq, SEQ_LENGTH)}@${replicaId}` as Stamp;
}

export function parseStamp(stamp: Stamp): ClockState & { replicaId: string } {
  const match = STAMP_PATTERN.exec(stamp);
  if (!match) throw new Error(`Invalid stamp: "${stamp}"`);
  return {
    ms: Number.parseInt(match[1]!, 16),
    seq: Number.parseInt(match[2]!, 16),
    replicaId: match[3]!,
  };
}

/** Parse and validate an untrusted string as a Stamp. */
export function asStamp(value: string): Stamp {
  if (!STAMP_PATTERN.test(value)) {
    throw new Error(
      `Invalid stamp: expected ${MS_LENGTH} hex ms characters, ${SEQ_LENGTH} hex sequence characters, and a replica ID`,
    );
  }
  return value as Stamp;
}

function assertReplicaId(replicaId: string): void {
  if (!REPLICA_ID_PATTERN.test(replicaId)) {
    throw new Error("Invalid replica ID: expected 1-128 letters, numbers, underscores, or hyphens");
  }
}

function assertIntegerInRange(name: string, value: number, max: number): void {
  if (!Number.isSafeInteger(value) || value < 0 || value > max) {
    throw new RangeError(`Invalid ${name}: expected an integer between 0 and ${max}`);
  }
}
