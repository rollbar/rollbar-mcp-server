import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AccessTokenSource,
  LoginRequiredError,
} from "../../../src/oauth/access-token.js";
import { getOAuthSettings } from "../../../src/oauth/settings.js";
import { TokenStore, type StoredLogin } from "../../../src/oauth/token-store.js";
import { jsonResponse, makeTempDir, NOW } from "./helpers.js";

const settings = getOAuthSettings({});

const stored: StoredLogin = {
  version: 1,
  issuer: "https://rollbar.com",
  clientId: "rollbar-mcp",
  accessToken: "access-1",
  accessTokenExpiresAt: NOW + 600_000,
  refreshToken: "refresh-1",
  scope: "openid profile email offline_access read write",
  accountId: 42,
  user: { id: "rollbar-7", username: "alice", email: "alice@example.com" },
  createdAt: NOW - 3_600_000,
};

type FetchArgs = [string | URL, RequestInit | undefined];

/** A token endpoint that rotates refresh-N to access-(N+1)/refresh-(N+1). */
function rotatingTokenEndpoint(overrides: Record<string, unknown> = {}) {
  return vi.fn(async (_url: string | URL, init?: RequestInit) => {
    const params = new URLSearchParams(init?.body as URLSearchParams);
    const n = Number(params.get("refresh_token")!.split("-")[1]) + 1;
    return jsonResponse({
      access_token: `access-${n}`,
      token_type: "Bearer",
      expires_in: 900,
      refresh_token: `refresh-${n}`,
      ...overrides,
    });
  });
}

function bodyOf(call: unknown): Record<string, string> {
  const [, init] = call as FetchArgs;
  return Object.fromEntries(new URLSearchParams(init!.body as URLSearchParams));
}

describe("AccessTokenSource", () => {
  let dir: string;
  let cleanup: () => Promise<void>;
  let store: TokenStore;

  function source(fetchFn: ReturnType<typeof vi.fn>) {
    return new AccessTokenSource(settings, store, {
      fetchFn,
      now: () => NOW,
    });
  }

  beforeEach(async () => {
    ({ dir, cleanup } = await makeTempDir());
    store = new TokenStore(path.join(dir, "auth", "rollbar-mcp@rollbar.com.json"), settings);
  });

  afterEach(async () => {
    await cleanup();
  });

  it("returns the stored access token while it's good for over a minute", async () => {
    await store.write({ ...stored, accessTokenExpiresAt: NOW + 61_000 });
    const fetchFn = vi.fn();
    await expect(source(fetchFn).get()).resolves.toBe("access-1");
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("refreshes a token that expires within a minute, and stores the new tokens", async () => {
    await store.write({ ...stored, accessTokenExpiresAt: NOW + 60_000 });
    const fetchFn = rotatingTokenEndpoint();

    await expect(source(fetchFn).get()).resolves.toBe("access-2");

    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFn.mock.calls[0] as FetchArgs;
    expect(String(url)).toBe("https://rollbar.com/oauth2/token");
    expect(init?.method).toBe("POST");
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(bodyOf(fetchFn.mock.calls[0])).toEqual({
      grant_type: "refresh_token",
      refresh_token: "refresh-1",
      client_id: "rollbar-mcp",
      // Exactly as configured, with no trailing slash.
      resource: "https://api.rollbar.com",
    });
    await expect(store.read()).resolves.toEqual({
      ...stored,
      accessToken: "access-2",
      accessTokenExpiresAt: NOW + 900_000,
      refreshToken: "refresh-2",
    });
  });

  it("keeps the scope, and the refresh token, when the response leaves them out", async () => {
    await store.write({ ...stored, accessTokenExpiresAt: NOW - 1 });
    const fetchFn = vi.fn(async () =>
      jsonResponse({ access_token: "access-2", token_type: "bearer", expires_in: 900 }),
    );
    await source(fetchFn).get();
    const saved = await store.read();
    expect(saved?.refreshToken).toBe("refresh-1");
    expect(saved?.scope).toBe(stored.scope);
  });

  it("stores a new scope", async () => {
    await store.write({ ...stored, accessTokenExpiresAt: NOW - 1 });
    await source(rotatingTokenEndpoint({ scope: "openid read" })).get();
    expect((await store.read())?.scope).toBe("openid read");
  });

  it("refreshes a token the API rejected, even if it hasn't expired", async () => {
    await store.write(stored);
    const fetchFn = rotatingTokenEndpoint();
    await expect(source(fetchFn).get("access-1")).resolves.toBe("access-2");
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("returns the stored token when a rejected one has already been replaced", async () => {
    await store.write({ ...stored, accessToken: "access-2" });
    const fetchFn = vi.fn();
    await expect(source(fetchFn).get("access-1")).resolves.toBe("access-2");
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("refreshes once for calls made at the same time", async () => {
    await store.write({ ...stored, accessTokenExpiresAt: NOW - 1 });
    const fetchFn = rotatingTokenEndpoint();
    const tokens = source(fetchFn);
    const results = await Promise.all([1, 2, 3, 4, 5].map(() => tokens.get()));
    expect(results).toEqual(Array(5).fill("access-2"));
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("refreshes with the stored refresh token, not one it read before waiting for the lock", async () => {
    await store.write({ ...stored, accessTokenExpiresAt: NOW - 1 });
    const fetchFn = rotatingTokenEndpoint();
    let waiting: Promise<string> | undefined;
    // Another process holds the lock. This one reads the expired login and
    // waits; meanwhile the other rotates the refresh token, leaving an access
    // token that's expired too, so this one still has to refresh.
    await store.withLock(async () => {
      waiting = source(fetchFn).get();
      await new Promise((resolve) => setTimeout(resolve, 100));
      await store.write({
        ...stored,
        accessToken: "access-5",
        accessTokenExpiresAt: NOW - 1,
        refreshToken: "refresh-5",
      });
    });
    await expect(waiting).resolves.toBe("access-6");
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(bodyOf(fetchFn.mock.calls[0])).toMatchObject({ refresh_token: "refresh-5" });
  });

  it("finds no login when another process logs out while it waits to refresh", async () => {
    await store.write({ ...stored, accessTokenExpiresAt: NOW - 1 });
    const fetchFn = rotatingTokenEndpoint();
    let waiting: Promise<string | null> | undefined;
    // Another process holds the lock, and logs out while this one waits.
    await store.withLock(async () => {
      waiting = source(fetchFn).getIfLoggedIn();
      await new Promise((resolve) => setTimeout(resolve, 100));
      await store.delete();
    });
    // So the caller goes on with the configured token, if there is one.
    await expect(waiting).resolves.toBeNull();
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("says to log in when another process logs out while a refused token waits to be renewed", async () => {
    const fetchFn = rotatingTokenEndpoint();
    await store.write(stored);
    let waiting: Promise<string> | undefined;
    await store.withLock(async () => {
      waiting = source(fetchFn).get("access-1");
      await new Promise((resolve) => setTimeout(resolve, 100));
      await store.delete();
    });
    await expect(waiting).rejects.toThrow(
      'Not logged in to Rollbar. Run "npx -y @rollbar/mcp-server login" to log in.',
    );
    expect(fetchFn).not.toHaveBeenCalled();
  });

  describe("when another process may have taken over", () => {
    beforeEach(async () => {
      await store.write({ ...stored, accessTokenExpiresAt: NOW - 1 });
    });

    const other: StoredLogin = {
      ...stored,
      accessToken: "access-other",
      refreshToken: "refresh-other",
    };

    it("stops a refresh whose lock is lost while the request is out", async () => {
      // Notices the loss within a second.
      store = new TokenStore(store.filePath, settings, { lockStaleMs: 2000 });
      const fetchFn = vi.fn(async (_url: string | URL, init?: RequestInit) => {
        await rm(`${store.filePath}.lock`, { recursive: true });
        return new Promise<Response>((_resolve, reject) => {
          init!.signal!.addEventListener("abort", () =>
            reject(init!.signal!.reason),
          );
        });
      });
      await expect(source(fetchFn).get()).rejects.toThrow(
        /^Couldn't refresh the Rollbar login: Lost the lock on /,
      );
      expect((await store.read())?.refreshToken).toBe("refresh-1");
    });

    it("doesn't overwrite a login stored during the refresh", async () => {
      const issue = rotatingTokenEndpoint();
      const fetchFn = vi.fn(async (url: string | URL, init?: RequestInit) => {
        await store.write(other);
        return issue(url, init);
      });
      await expect(source(fetchFn).get()).rejects.toThrow(
        "Another process changed the stored Rollbar login during the refresh. Try again.",
      );
      await expect(store.read()).resolves.toEqual(other);
    });

    it("doesn't delete a login stored during a refresh Rollbar refused", async () => {
      const fetchFn = vi.fn(async () => {
        await store.write(other);
        return jsonResponse({ error: "invalid_grant" }, 400);
      });
      await expect(source(fetchFn).get()).rejects.toThrow(/Another process changed/);
      await expect(store.read()).resolves.toEqual(other);
    });
  });

  it("deletes a login Rollbar has ended, and says to log in", async () => {
    await store.write({ ...stored, accessTokenExpiresAt: NOW - 1 });
    const fetchFn = vi.fn(async () =>
      jsonResponse({ error: "invalid_grant", error_description: "revoked" }, 400),
    );
    const failure = source(fetchFn).get();
    await expect(failure).rejects.toBeInstanceOf(LoginRequiredError);
    await expect(failure).rejects.toThrow(
      'The Rollbar login has ended: it expired or was revoked. Run "npx -y @rollbar/mcp-server login" to log in.',
    );
    await expect(store.read()).resolves.toBeNull();
  });

  it("keeps the login when Rollbar refuses for another reason", async () => {
    await store.write({ ...stored, accessTokenExpiresAt: NOW - 1 });
    const fetchFn = vi.fn(async () =>
      jsonResponse({ error: "temporarily_unavailable", error_description: "try\nlater" }, 503),
    );
    await expect(source(fetchFn).get()).rejects.toThrow(
      "Rollbar refused to refresh the login: temporarily_unavailable (try later).",
    );
    expect((await store.read())?.refreshToken).toBe("refresh-1");
  });

  it("keeps the login when Rollbar can't be reached", async () => {
    await store.write({ ...stored, accessTokenExpiresAt: NOW - 1 });
    const fetchFn = vi.fn(async () => {
      throw new Error("getaddrinfo ENOTFOUND rollbar.com");
    });
    await expect(source(fetchFn).get()).rejects.toThrow(
      "Couldn't refresh the Rollbar login: getaddrinfo ENOTFOUND rollbar.com",
    );
    expect((await store.read())?.refreshToken).toBe("refresh-1");
  });

  it("refuses a token type other than bearer", async () => {
    await store.write({ ...stored, accessTokenExpiresAt: NOW - 1 });
    await expect(
      source(rotatingTokenEndpoint({ token_type: "DPoP" })).get(),
    ).rejects.toThrow(/unexpected token type, "DPoP"/);
  });

  it("says to log in when nothing is stored", async () => {
    const failure = source(vi.fn()).get();
    await expect(failure).rejects.toBeInstanceOf(LoginRequiredError);
    await expect(failure).rejects.toThrow(
      'Not logged in to Rollbar. Run "npx -y @rollbar/mcp-server login" to log in.',
    );
  });

  it("says to log in when the stored login is unreadable", async () => {
    await mkdir(path.dirname(store.filePath), { recursive: true });
    await writeFile(store.filePath, "garbage");
    await expect(source(vi.fn()).get()).rejects.toThrow(/not valid JSON\. Run ".*login" to log in\./);
  });

  it("says to log in when an expired login has no refresh token", async () => {
    await store.write({ ...stored, accessTokenExpiresAt: NOW - 1, refreshToken: undefined });
    const fetchFn = vi.fn();
    await expect(source(fetchFn).get()).rejects.toThrow(/has expired, and it has no refresh token/);
    expect(fetchFn).not.toHaveBeenCalled();
  });
});
