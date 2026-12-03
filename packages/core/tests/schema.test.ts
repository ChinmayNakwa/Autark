import { describe, expect, it } from "vitest";
import { compiledCount, MAX_COMPILED, riskyPattern, validate, validateInput } from "../src/schema.js";

const schema = {
  type: "object",
  required: ["rate", "from"],
  properties: { rate: { type: "number" }, from: { type: "string" } },
  additionalProperties: false,
};

describe("output schema validation", () => {
  it("accepts conforming output", () => {
    expect(validate(schema, { rate: 105.2, from: "GBP" }).ok).toBe(true);
  });
  it("rejects wrong types without coercing", () => {
    expect(validate(schema, { rate: "105.2", from: "GBP" }).ok).toBe(false);
  });
  it("rejects missing fields and extra fields", () => {
    expect(validate(schema, { rate: 1 }).ok).toBe(false);
    expect(validate(schema, { rate: 1, from: "GBP", junk: true }).ok).toBe(false);
  });
  it("rejects non-objects (junk text, null, arrays)", () => {
    for (const bad of ["lol", null, [], 7]) expect(validate(schema, bad).ok).toBe(false);
  });
});

describe("input validation", () => {
  const pageSchema = { type: "object", properties: { page: { type: "integer", minimum: 1 } } };
  it("coerces query-string values to the declared types", () => {
    const data: Record<string, unknown> = { page: "2" };
    expect(validateInput(pageSchema, data).ok).toBe(true);
    expect(data.page).toBe(2);
  });
  it("rejects values outside the schema", () => {
    expect(validateInput(pageSchema, { page: "0" }).ok).toBe(false);
  });
});

describe("compiled schema cache", () => {
  it("stays bounded when every request brings a new schema, and still validates after starting over", () => {
    for (let i = 0; i < MAX_COMPILED + 5; i++) validate({ type: "object", properties: { [`f${i}`]: { type: "number" } } }, {});
    expect(compiledCount()).toBeLessThanOrEqual(MAX_COMPILED);
    expect(validate(schema, { rate: 1, from: "GBP" }).ok).toBe(true);
    expect(validate(schema, { rate: "x", from: "GBP" })).toMatchObject({
      ok: false,
      error: expect.stringMatching(/must be number/),
    });
  });
});

describe("regex patterns that can hang the server", () => {
  it.each(["^(a+)+$", "(a|aa)*", "(\\w+\\s?)*$", "((ab)*)+", "([a-z]{1,3}){2,}"])("%s is refused", (p) =>
    expect(riskyPattern(p)).toBe(true),
  );
  it.each(["^[A-Z]{3}$", "^\\d+$", "[\\u0900-\\u097F]", "(\\d{1,3}\\.){3}\\d{1,3}", "(?:ab)+", "\\(a+\\)+", "[(a+)]+"])(
    "%s is allowed",
    (p) => expect(riskyPattern(p)).toBe(false),
  );

  it("validation fails fast instead of backtracking", () => {
    const started = Date.now();
    const r = validateInput({ type: "object", properties: { q: { type: "string", pattern: "^(a+)+$" } } }, {
      q: "a".repeat(40) + "!",
    });
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/nested repetition/) });
    expect(Date.now() - started).toBeLessThan(100);
  });
});
