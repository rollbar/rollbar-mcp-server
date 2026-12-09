import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { callerFromAuthInfo } from "../../src/hosted.js";
import {
  __cachedTokenCountForTests,
  __resetProjectsCacheForTests,
  getProjects,
} from "../../src/utils/projects-cache.js";

describe("callerFromAuthInfo", () => {
  const base = { token: "tok", clientId: "client", scopes: ["read"] };

  it.each(["oauth", "project", "account", "user"])(
    "takes a %s token",
    (tokenType) => {
      expect(callerFromAuthInfo({ ...base, extra: { tokenType } })).toEqual({
        token: "tok",
        tokenType,
        scopes: ["read"],
      });
    },
  );

  it("takes a project token's project name", () => {
    expect(
      callerFromAuthInfo({
        ...base,
        extra: { tokenType: "project", projectName: "Backend" },
      }),
    ).toEqual({
      token: "tok",
      tokenType: "project",
      scopes: ["read"],
      projectName: "Backend",
    });
  });

  it.each([
    ["an empty project name", ""],
    ["a project name that isn't a string", 7],
  ])("refuses %s", (_case, projectName) => {
    expect(() =>
      callerFromAuthInfo({
        ...base,
        extra: { tokenType: "project", projectName },
      }),
    ).toThrow(/extra.projectName must be the project token's project name/);
  });

  it.each([
    ["no authInfo", undefined],
    ["no token type", { ...base }],
    ["an unknown token type", { ...base, extra: { tokenType: "session" } }],
    ["an empty token", { ...base, token: "", extra: { tokenType: "oauth" } }],
  ])("refuses %s", (_case, authInfo) => {
    expect(() => callerFromAuthInfo(authInfo)).toThrow(
      /needs authInfo with the verified token, its scopes, and extra.tokenType/,
    );
  });
});

describe("the projects cache, with many callers", () => {
  beforeEach(() => {
    __resetProjectsCacheForTests();
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ err: 0, result: [] }), { status: 200 }),
      ),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    __resetProjectsCacheForTests();
  });

  it("keeps at most 1000 tokens' projects", async () => {
    for (let i = 0; i < 1005; i++) {
      await getProjects({
        token: `token-${i}`,
        tokenType: "oauth",
        apiBase: "http://127.0.0.1:3000/api/1",
      });
    }
    expect(__cachedTokenCountForTests()).toBe(1000);
  });
});
