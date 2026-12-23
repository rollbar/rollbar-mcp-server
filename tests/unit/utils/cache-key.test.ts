import { describe, expect, it } from "vitest";
import { accessCacheKey } from "../../../src/utils/cache-key.js";

describe("accessCacheKey", () => {
  const apiBase = "https://api.rollbar.com/api/1";

  it("never holds the token itself", () => {
    expect(accessCacheKey({ apiBase, token: "secret-token" })).not.toContain(
      "secret-token",
    );
  });

  it("tells tokens and APIs apart", () => {
    const key = accessCacheKey({ apiBase, token: "a" });
    expect(accessCacheKey({ apiBase, token: "a" })).toBe(key);
    expect(accessCacheKey({ apiBase, token: "b" })).not.toBe(key);
    expect(
      accessCacheKey({ apiBase: "https://rollbar.example/api/1", token: "a" }),
    ).not.toBe(key);
  });
});
