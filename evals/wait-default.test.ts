import { afterEach, describe, expect, it } from "vitest";
import { defaultWait } from "instinct-mcp-core";

const KEY = "INSTINCT_MCP_WAIT_DEFAULT";
const original = process.env[KEY];

afterEach(() => {
  if (original === undefined) delete process.env[KEY];
  else process.env[KEY] = original;
});

describe("defaultWait", () => {
  it("blocks by default (stdio clients own the process)", () => {
    delete process.env[KEY];
    expect(defaultWait()).toBe(true);
  });

  it("returns false when the HTTP transport set it to false", () => {
    process.env[KEY] = "false";
    expect(defaultWait()).toBe(false);
  });

  it("treats any other value as true so an explicit wait=true still holds", () => {
    process.env[KEY] = "true";
    expect(defaultWait()).toBe(true);
    process.env[KEY] = "0";
    expect(defaultWait()).toBe(true);
  });
});
