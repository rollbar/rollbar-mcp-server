import { chmod, mkdir, readdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  isOAuthCommand,
  runOAuthCommand,
  type CommandContext,
} from "../../../src/oauth/commands.js";
import { TokenStore, type StoredLogin } from "../../../src/oauth/token-store.js";
import {
  approve,
  fakeBrowser,
  jsonResponse,
  makeTempDir,
  NOW,
  tokenEndpoint,
} from "./helpers.js";

const isRoot = process.getuid?.() === 0;

const stored: StoredLogin = {
  version: 1,
  issuer: "https://rollbar.com",
  clientId: "rollbar-mcp",
  accessToken: "access-secret",
  accessTokenExpiresAt: NOW + 600_000,
  refreshToken: "refresh-secret",
  scope: "openid profile email offline_access read write",
  accountId: 42,
  user: { id: "rollbar-7", username: "alice", email: "alice@example.com" },
  createdAt: NOW - 300_000,
};

describe("isOAuthCommand", () => {
  it("matches only the three commands", () => {
    expect(isOAuthCommand("login")).toBe(true);
    expect(isOAuthCommand("logout")).toBe(true);
    expect(isOAuthCommand("status")).toBe(true);
    expect(isOAuthCommand("serve")).toBe(false);
    expect(isOAuthCommand(undefined)).toBe(false);
  });
});

describe("runOAuthCommand", () => {
  let dir: string;
  let cleanup: () => Promise<void>;
  let store: TokenStore;
  let out: string[];
  let err: string[];

  function context(overrides: Partial<CommandContext> = {}): CommandContext {
    return {
      env: { ROLLBAR_CONFIG_DIR: dir },
      out: (message) => out.push(message),
      err: (message) => err.push(message),
      openBrowser: vi.fn(async () => true),
      fetchFn: vi.fn(),
      now: () => NOW,
      ...overrides,
    };
  }

  beforeEach(async () => {
    ({ dir, cleanup } = await makeTempDir());
    store = new TokenStore(path.join(dir, "auth", "rollbar-mcp@rollbar.com.json"), {
      issuer: "https://rollbar.com",
      clientId: "rollbar-mcp",
    });
    out = [];
    err = [];
  });

  afterEach(async () => {
    await cleanup();
  });

  describe("status", () => {
    it("says how to log in when there's no login", async () => {
      await expect(runOAuthCommand("status", [], context())).resolves.toBe(1);
      expect(out).toEqual([
        'Not logged in to Rollbar. Run "npx -y @rollbar/mcp-server login" to log in.',
      ]);
    });

    it("describes the stored login without showing the tokens", async () => {
      await store.write(stored);
      await expect(runOAuthCommand("status", [], context())).resolves.toBe(0);
      const output = out.join("\n");
      expect(output).toContain(
        "Logged in to https://rollbar.com as alice (alice@example.com).",
      );
      expect(output).toMatch(/Account ID: +42/);
      expect(output).toMatch(/Access token: +expires 2026-11-30T12:10:00.000Z/);
      expect(output).toMatch(/Refresh token: +stored/);
      expect(output).toContain(store.filePath);
      expect(output).not.toContain("secret");
    });

    it("says when the access token has expired", async () => {
      await store.write({ ...stored, accessTokenExpiresAt: NOW - 1 });
      await runOAuthCommand("status", [], context());
      expect(out.join("\n")).toMatch(/Access token: +expired/);
    });

    it("reports an unreadable login", async () => {
      await mkdir(path.dirname(store.filePath), { recursive: true });
      await writeFile(store.filePath, "garbage");
      await expect(runOAuthCommand("status", [], context())).resolves.toBe(1);
      expect(err[0]).toMatch(/not valid JSON.*logout/);
    });
  });

  describe("logout", () => {
    it("revokes the grant with the refresh token, then deletes the login", async () => {
      await store.write(stored);
      const fetchFn = vi.fn(async () => new Response(null, { status: 200 }));

      await expect(
        runOAuthCommand("logout", [], context({ fetchFn })),
      ).resolves.toBe(0);

      expect(fetchFn).toHaveBeenCalledTimes(1);
      const [url, init] = fetchFn.mock.calls[0] as unknown as [
        string,
        RequestInit,
      ];
      expect(url).toBe("https://rollbar.com/oauth2/revoke");
      expect(Object.fromEntries(init.body as URLSearchParams)).toEqual({
        token: "refresh-secret",
        token_type_hint: "refresh_token",
        client_id: "rollbar-mcp",
      });
      await expect(store.read()).resolves.toBeNull();
      expect(out).toEqual([
        `Logged out of Rollbar and deleted ${store.filePath}.`,
      ]);
      expect(err).toEqual([]);
    });

    it("revokes with the access token when there's no refresh token", async () => {
      await store.write({ ...stored, refreshToken: undefined });
      const fetchFn = vi.fn(async () => new Response(null, { status: 200 }));
      await runOAuthCommand("logout", [], context({ fetchFn }));
      const init = (fetchFn.mock.calls[0] as unknown as [string, RequestInit])[1];
      expect(Object.fromEntries(init.body as URLSearchParams)).toMatchObject({
        token: "access-secret",
        token_type_hint: "access_token",
      });
    });

    it("still deletes the login when revocation fails", async () => {
      await store.write(stored);
      const fetchFn = vi.fn(async () =>
        jsonResponse({ error: "temporarily_unavailable" }, 503),
      );

      await expect(
        runOAuthCommand("logout", [], context({ fetchFn })),
      ).resolves.toBe(0);

      expect(err).toEqual([
        "Couldn't revoke the login with Rollbar (HTTP 503, temporarily_unavailable). Rollbar keeps it until it expires.",
      ]);
      await expect(store.read()).resolves.toBeNull();
    });

    it("still deletes the login when Rollbar can't be reached", async () => {
      await store.write(stored);
      const fetchFn = vi.fn(async () => {
        throw new Error("getaddrinfo ENOTFOUND rollbar.com");
      });
      await runOAuthCommand("logout", [], context({ fetchFn }));
      expect(err[0]).toMatch(/ENOTFOUND/);
      await expect(store.read()).resolves.toBeNull();
    });

    it("deletes an unreadable login without revoking", async () => {
      await mkdir(path.dirname(store.filePath), { recursive: true });
      await writeFile(store.filePath, "garbage");
      const fetchFn = vi.fn();
      await expect(
        runOAuthCommand("logout", [], context({ fetchFn })),
      ).resolves.toBe(0);
      expect(fetchFn).not.toHaveBeenCalled();
      await expect(store.read()).resolves.toBeNull();
    });

    it("never sends another issuer's login to this one", async () => {
      await mkdir(path.dirname(store.filePath), { recursive: true });
      await writeFile(
        store.filePath,
        JSON.stringify({ ...stored, issuer: "https://rollbar.example" }),
      );
      const fetchFn = vi.fn();
      await expect(
        runOAuthCommand("logout", [], context({ fetchFn })),
      ).resolves.toBe(0);
      expect(fetchFn).not.toHaveBeenCalled();
      await expect(store.read()).resolves.toBeNull();
    });

    it("does nothing when there's no login", async () => {
      const fetchFn = vi.fn();
      await expect(
        runOAuthCommand("logout", [], context({ fetchFn })),
      ).resolves.toBe(0);
      expect(out).toEqual(["Not logged in to Rollbar."]);
      expect(fetchFn).not.toHaveBeenCalled();
      expect(await readdir(dir)).toEqual([]);
    });
  });

  describe("login", () => {
    function loginContext() {
      const browser = fakeBrowser(approve());
      const issue = tokenEndpoint(
        () => browser.visits[0].authorizationUrl.searchParams.get("nonce")!,
      );
      const fetchFn = vi.fn(async (url: string | URL, init?: RequestInit) =>
        String(url).endsWith("/oauth2/revoke")
          ? new Response(null, { status: 200 })
          : issue(url, init),
      );
      return { browser, fetchFn, ctx: context({ openBrowser: browser.openBrowser, fetchFn }) };
    }

    it("stores the login and says where", async () => {
      const { ctx } = loginContext();

      await expect(runOAuthCommand("login", [], ctx)).resolves.toBe(0);

      const saved = await store.read();
      expect(saved).toMatchObject({
        refreshToken: "refresh-1",
        accountId: 42,
        user: { username: "alice" },
      });
      expect(out).toContain(
        "Logged in to Rollbar as alice (alice@example.com) in account 42.",
      );
      expect(out).toContain(`Tokens are stored in ${store.filePath}.`);
    });

    it("revokes the login it replaces", async () => {
      await store.write(stored);
      const { ctx, fetchFn } = loginContext();

      await expect(runOAuthCommand("login", [], ctx)).resolves.toBe(0);

      const revoke = fetchFn.mock.calls.find(([url]) =>
        String(url).endsWith("/oauth2/revoke"),
      );
      expect(Object.fromEntries(revoke![1]!.body as URLSearchParams)).toMatchObject(
        { token: "refresh-secret" },
      );
      expect((await store.read())?.refreshToken).toBe("refresh-1");
    });

    it("revokes the login stored when it finishes, not when it started", async () => {
      await store.write(stored);
      const { ctx, fetchFn, browser } = loginContext();
      // A refresh rotates the stored tokens while the browser is open.
      const openBrowser = vi.fn(async (url: string) => {
        await store.write({ ...stored, refreshToken: "refresh-rotated" });
        return browser.openBrowser(url);
      });

      await expect(
        runOAuthCommand("login", [], { ...ctx, openBrowser }),
      ).resolves.toBe(0);

      const revokes = fetchFn.mock.calls.filter(([url]) =>
        String(url).endsWith("/oauth2/revoke"),
      );
      expect(revokes).toHaveLength(1);
      expect(
        Object.fromEntries(revokes[0][1]!.body as URLSearchParams),
      ).toMatchObject({ token: "refresh-rotated" });
      expect((await store.read())?.refreshToken).toBe("refresh-1");
    });

    it("listens on --callback-port", async () => {
      const probe = createServer();
      await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
      const port = (probe.address() as AddressInfo).port;
      await new Promise<void>((resolve) => probe.close(() => resolve()));
      const { ctx, browser } = loginContext();

      await expect(
        runOAuthCommand("login", ["--callback-port", String(port)], ctx),
      ).resolves.toBe(0);

      expect(
        browser.visits[0].authorizationUrl.searchParams.get("redirect_uri"),
      ).toBe(`http://127.0.0.1:${port}/callback`);
    });

    (process.platform === "win32" || isRoot ? it.skip : it)(
      "fails before opening the browser when the login can't be saved",
      async () => {
        await chmod(dir, 0o500);
        const openBrowser = vi.fn();
        try {
          await expect(
            runOAuthCommand("login", [], context({ openBrowser })),
          ).resolves.toBe(1);
        } finally {
          await chmod(dir, 0o700);
        }
        expect(openBrowser).not.toHaveBeenCalled();
        expect(err[0]).toMatch(/^Error: Can't save a login in .*ROLLBAR_CONFIG_DIR/);
      },
    );

    it("reports a failed login", async () => {
      const browser = fakeBrowser((url) => ({
        error: "access_denied",
        state: url.searchParams.get("state")!,
      }));
      await expect(
        runOAuthCommand(
          "login",
          [],
          context({ openBrowser: browser.openBrowser }),
        ),
      ).resolves.toBe(1);
      expect(err).toEqual(["Error: The request was denied in the browser."]);
      await expect(store.read()).resolves.toBeNull();
    });
  });

  describe("usage", () => {
    it.each([
      [["--callback-port", "abc"], /--callback-port must be a port number/],
      [["--callback-port=0"], /--callback-port must be a port number/],
      [["--callback-port"], /--callback-port must be a port number/],
      [["--bogus"], /Unknown option "--bogus"/],
    ])("refuses login %j", async (args, message) => {
      await expect(runOAuthCommand("login", args, context())).resolves.toBe(2);
      expect(err[0]).toMatch(message);
      expect(err[0]).toMatch(/Usage: rollbar-mcp-server/);
    });

    it("refuses options on status and logout", async () => {
      await expect(
        runOAuthCommand("status", ["--verbose"], context()),
      ).resolves.toBe(2);
      expect(err[0]).toMatch(/"status" takes no options/);
    });

    it("prints help", async () => {
      await expect(runOAuthCommand("login", ["--help"], context())).resolves.toBe(
        0,
      );
      expect(out[0]).toMatch(/--callback-port <port>/);
    });

    it("reports a bad ROLLBAR_OAUTH_ISSUER", async () => {
      await expect(
        runOAuthCommand(
          "status",
          [],
          context({
            env: { ROLLBAR_CONFIG_DIR: dir, ROLLBAR_OAUTH_ISSUER: "nope" },
          }),
        ),
      ).resolves.toBe(1);
      expect(err[0]).toMatch(/ROLLBAR_OAUTH_ISSUER must be an http\(s\) URL/);
    });
  });
});
