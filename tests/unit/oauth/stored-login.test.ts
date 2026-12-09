import { writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccessTokenSource } from "../../../src/oauth/access-token.js";
import { getOAuthSettings } from "../../../src/oauth/settings.js";
import { StoredLogin } from "../../../src/oauth/stored-login.js";
import {
  getTokenFilePath,
  TokenStore,
  type StoredLogin as StoredLoginData,
} from "../../../src/oauth/token-store.js";
import { jsonResponse, makeTempDir, NOW } from "./helpers.js";

const stored: StoredLoginData = {
  version: 1,
  issuer: "https://rollbar.com",
  clientId: "rollbar-mcp",
  accessToken: "access-1",
  accessTokenExpiresAt: NOW + 600_000,
  refreshToken: "refresh-1",
  user: { id: "rollbar-7" },
  createdAt: NOW - 3_600_000,
};

describe("StoredLogin", () => {
  let dir: string;
  let cleanup: () => Promise<void>;

  beforeEach(async () => {
    ({ dir, cleanup } = await makeTempDir());
  });

  afterEach(async () => {
    await cleanup();
  });

  function login(
    env: NodeJS.ProcessEnv = {},
    fetchFn: ReturnType<typeof vi.fn> = vi.fn(),
  ) {
    const settings = getOAuthSettings(env);
    const store = new TokenStore(
      getTokenFilePath(settings, { ROLLBAR_CONFIG_DIR: dir }),
      settings,
    );
    const tokens = new AccessTokenSource(settings, store, {
      fetchFn,
      now: () => NOW,
    });
    return { store, login: new StoredLogin(store, tokens, settings) };
  }

  it("has no access when nobody is logged in", async () => {
    const { login: none } = login();
    await expect(none.exists()).resolves.toBe(false);
    await expect(none.access()).resolves.toBeNull();
  });

  it("gives the access token, sent as Bearer to the login's own API", async () => {
    const { store, login: loggedIn } = login();
    await store.write(stored);

    await expect(loggedIn.exists()).resolves.toBe(true);
    await expect(loggedIn.access()).resolves.toEqual({
      token: "access-1",
      tokenType: "oauth",
      apiBase: "https://api.rollbar.com/api/1",
      renew: expect.any(Function),
      currentToken: expect.any(Function),
    });
    expect(loggedIn.loginCommand).toBe("npx -y @rollbar/mcp-server login");
  });

  it("reads the login file once for a token that's still fresh", async () => {
    const { store, login: loggedIn } = login();
    await store.write(stored);
    const read = vi.spyOn(store, "read");

    await loggedIn.access();

    expect(read).toHaveBeenCalledTimes(1);
  });

  it("sends a login to another Rollbar only to that Rollbar's API", async () => {
    const env = {
      ROLLBAR_OAUTH_ISSUER: "http://localhost:8080",
      ROLLBAR_OAUTH_RESOURCE: "http://localhost:3000",
    };
    const { store, login: dev } = login(env);
    await store.write({ ...stored, issuer: "http://localhost:8080" });

    await expect(dev.access()).resolves.toMatchObject({
      apiBase: "http://localhost:3000/api/1",
    });
  });

  it("renews a token the API refused", async () => {
    const fetchFn = vi.fn(async () =>
      jsonResponse({
        access_token: "access-2",
        token_type: "Bearer",
        expires_in: 900,
        refresh_token: "refresh-2",
      }),
    );
    const { store, login: loggedIn } = login({}, fetchFn);
    await store.write(stored);

    const access = await loggedIn.access();
    expect(access?.currentToken?.()).toBe("access-1");
    await expect(access?.renew?.("access-1")).resolves.toBe("access-2");
    expect(fetchFn).toHaveBeenCalledTimes(1);
    // The rest of the tool call sends the new token, without being refused
    // first.
    expect(access?.currentToken?.()).toBe("access-2");
  });

  it("fails, and deletes the login, when the login has ended", async () => {
    const fetchFn = vi.fn(async () =>
      jsonResponse({ error: "invalid_grant" }, 400),
    );
    const { store, login: ended } = login({}, fetchFn);
    await store.write({ ...stored, accessTokenExpiresAt: NOW - 1 });

    await expect(ended.access()).rejects.toThrow(
      "The Rollbar login has ended: it expired or was revoked.",
    );
    await expect(ended.access()).resolves.toBeNull();
  });

  it("fails when the login file can't be read", async () => {
    const { store, login: broken } = login();
    await mkdir(path.dirname(store.filePath), { recursive: true });
    await writeFile(store.filePath, "not json");

    await expect(broken.exists()).rejects.toThrow(/is not valid JSON/);
    await expect(broken.access()).rejects.toThrow(/is not valid JSON/);
  });

  it("finds the login for ROLLBAR_OAUTH_ISSUER in ROLLBAR_CONFIG_DIR", async () => {
    const env = { ROLLBAR_CONFIG_DIR: dir };
    const settings = getOAuthSettings(env);
    await new TokenStore(getTokenFilePath(settings, env), settings).write({
      ...stored,
      accessTokenExpiresAt: Date.now() + 600_000,
    });

    await expect(
      StoredLogin.fromEnvironment(env).access(),
    ).resolves.toMatchObject({ token: "access-1", tokenType: "oauth" });
  });
});
