export type JsonPrimitive = null | boolean | number | string;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };

export function assertJsonValue(value: unknown, path = "$", ancestors = new Set<object>()): void {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  ) {
    return;
  }

  if (typeof value !== "object") {
    throw new TypeError(`Invalid JSON value at ${path}`);
  }
  if (ancestors.has(value)) {
    throw new TypeError(`Circular JSON value at ${path}`);
  }

  ancestors.add(value);
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index++) {
      assertJsonValue(value[index], `${path}[${index}]`, ancestors);
    }
  } else {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new TypeError(`Invalid JSON object at ${path}`);
    }
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (key === "__proto__") throw new TypeError(`Unsafe JSON key at ${path}`);
      assertJsonValue(child, `${path}.${key}`, ancestors);
    }
  }
  ancestors.delete(value);
}

export function canonicalStringify(value: unknown): string {
  assertJsonValue(value);
  return JSON.stringify(sortJson(value));
}

function sortJson(value: unknown): JsonValue {
  if (value === null || typeof value !== "object") return value as JsonPrimitive;
  if (Array.isArray(value)) return value.map(sortJson);

  const sorted: Record<string, JsonValue> = {};
  for (const key of Object.keys(value).sort()) {
    sorted[key] = sortJson((value as Record<string, unknown>)[key]);
  }
  return sorted;
}
