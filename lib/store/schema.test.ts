import { describe, expect, test } from "bun:test";
import { validate } from "./schema";

describe("validate", () => {
  test("throws for asynchronous schemas", () => {
    const asyncSchema = {
      "~standard": {
        validate: () => Promise.resolve({ value: {} }),
      },
    };

    expect(() => validate(asyncSchema as any, {})).toThrow("Schema validation must be synchronous");
  });

  test("throws for schema validation issues", () => {
    const failingSchema = {
      "~standard": {
        validate: () => ({
          issues: [{ message: "Validation failed", path: ["field"] }],
        }),
      },
    };

    expect(() => validate(failingSchema as any, {})).toThrow();
  });
});
