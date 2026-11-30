import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it, vi } from "vitest";
import {
  buildAuthorizationUrl,
  checkCallbackParams,
  createPkcePair,
  decodeJwtPayload,
  LoginError,
  loginWithBrowser,
  pkceChallenge,
} from "../../../src/oauth/login.js";
import { getOAuthSettings } from "../../../src/oauth/settings.js";
import {
  approve,
  fakeBrowser,
  ISSUER,
  jsonResponse,
  makeIdToken,
  makeJwt,
  NOW,
  tokenEndpoint,
} from "./helpers.js";

const settings = getOAuthSettings({});

describe("PKCE", () => {
  it("derives the S256 challenge (RFC 7636 appendix B)", () => {
    expect(pkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe(
      "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
    );
  });

  it("makes a fresh 43-character verifier each time", () => {
    const a = createPkcePair();
    const b = createPkcePair();
    expect(a.verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(a.challenge).toBe(pkceChallenge(a.verifier));
    expect(a.verifier).not.toBe(b.verifier);
  });
});

describe("decodeJwtPayload", () => {
  it("returns the payload of a JWT", () => {
    expect(decodeJwtPayload(makeJwt({ sub: "rollbar-7" }))).toEqual({
      sub: "rollbar-7",
    });
  });

  it.each([
    ["an opaque token", "abc123"],
    ["a payload that isn't JSON", "a.bm90IGpzb24.c"],
    ["a payload that isn't an object", `a.${Buffer.from("[1]").toString("base64url")}.c`],
  ])("returns null for %s", (_label, token) => {
    expect(decodeJwtPayload(token)).toBeNull();
  });
});

describe("buildAuthorizationUrl", () => {
  it("asks for a code with PKCE, state, nonce, resource and the account picker", () => {
    const url = new URL(
      buildAuthorizationUrl(settings, {
        redirectUri: "http://127.0.0.1:5000/callback",
        state: "state-1",
        nonce: "nonce-1",
        codeChallenge: "challenge-1",
      }),
    );
    expect(`${url.origin}${url.pathname}`).toBe(
      "https://rollbar.com/oauth2/authorize",
    );
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: "code",
      client_id: "rollbar-mcp",
      redirect_uri: "http://127.0.0.1:5000/callback",
      scope: "openid profile email offline_access read write",
      state: "state-1",
      nonce: "nonce-1",
      code_challenge: "challenge-1",
      code_challenge_method: "S256",
      resource: "https://api.rollbar.com",
      prompt: "select_account",
    });
  });
});

describe("checkCallbackParams", () => {
  const expected = { state: "state-1", issuer: ISSUER };
  const check = (query: Record<string, string>) =>
    checkCallbackParams(new URLSearchParams(query), expected);

  it("returns the code", () => {
    expect(check({ code: "c", state: "state-1", iss: ISSUER })).toEqual({
      code: "c",
    });
  });

  it("accepts a response without iss", () => {
    expect(check({ code: "c", state: "state-1" })).toEqual({ code: "c" });
  });

  it("checks state before anything else", () => {
    expect(check({ error: "access_denied", state: "other" })).toEqual({
      error: expect.stringMatching(/different login request/),
    });
    expect(check({ code: "c" })).toEqual({
      error: expect.stringMatching(/different login request/),
    });
  });

  it("refuses a response from another issuer", () => {
    expect(
      check({ code: "c", state: "state-1", iss: "https://evil.example" }),
    ).toEqual({ error: expect.stringMatching(/came from https:\/\/evil/) });
  });

  it("reports a denied request", () => {
    expect(check({ error: "access_denied", state: "state-1" })).toEqual({
      error: "The request was denied in the browser.",
    });
  });

  it("reports other errors without control characters", () => {
    expect(
      check({
        error: "invalid_scope",
        error_description: "bad\u001b[31m scope",
        state: "state-1",
      }),
    ).toEqual({
      error: "Rollbar refused the request: invalid_scope (bad [31m scope).",
    });
  });

  it("reports a missing code", () => {
    expect(check({ state: "state-1" })).toEqual({
      error: expect.stringMatching(/no authorization code/),
    });
  });
});

describe("loginWithBrowser", () => {
  function nonceOf(browser: ReturnType<typeof fakeBrowser>) {
    return () => browser.visits[0].authorizationUrl.searchParams.get("nonce")!;
  }

  function run(
    browser: ReturnType<typeof fakeBrowser>,
    fetchFn: (url: string | URL, init?: RequestInit) => Promise<Response>,
    extra: Partial<Parameters<typeof loginWithBrowser>[0]> = {},
  ) {
    return loginWithBrowser({
      settings,
      openBrowser: browser.openBrowser,
      print: vi.fn(),
      fetchFn,
      now: () => NOW,
      ...extra,
    });
  }

  it("exchanges the code and returns the login to store", async () => {
    const browser = fakeBrowser(approve("code-1"));
    const fetchFn = tokenEndpoint(nonceOf(browser));

    const login = await run(browser, fetchFn);

    expect(login).toEqual({
      version: 1,
      issuer: "https://rollbar.com",
      clientId: "rollbar-mcp",
      accessToken: expect.any(String),
      accessTokenExpiresAt: NOW + 900_000,
      refreshToken: "refresh-1",
      scope: "openid profile email offline_access read write",
      accountId: 42,
      user: { id: "rollbar-7", username: "alice", email: "alice@example.com" },
      createdAt: NOW,
    });
    expect(browser.visits[0].page.status).toBe(200);
    expect(await browser.visits[0].page.text()).toMatch(/Authorization received/);
  });

  it("sends the code, verifier, redirect URI, client and exact resource to the token endpoint", async () => {
    const browser = fakeBrowser(approve("code-1"));
    const fetchFn = tokenEndpoint(nonceOf(browser));

    await run(browser, fetchFn);

    const authorizationUrl = browser.visits[0].authorizationUrl;
    const redirectUri = authorizationUrl.searchParams.get("redirect_uri")!;
    expect(redirectUri).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);

    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFn.mock.calls[0];
    expect(String(url)).toBe("https://rollbar.com/oauth2/token");
    expect(init?.method).toBe("POST");
    const body = Object.fromEntries(init?.body as URLSearchParams);
    expect(body).toEqual({
      grant_type: "authorization_code",
      code: "code-1",
      code_verifier: expect.any(String),
      redirect_uri: redirectUri,
      client_id: "rollbar-mcp",
      resource: "https://api.rollbar.com",
    });
    expect(pkceChallenge(body.code_verifier)).toBe(
      authorizationUrl.searchParams.get("code_challenge"),
    );
  });

  it("listens on the port it's given", async () => {
    const probe = createServer();
    await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
    const port = (probe.address() as AddressInfo).port;
    await new Promise<void>((resolve) => probe.close(() => resolve()));

    const browser = fakeBrowser(approve());
    await run(browser, tokenEndpoint(nonceOf(browser)), { callbackPort: port });

    expect(
      browser.visits[0].authorizationUrl.searchParams.get("redirect_uri"),
    ).toBe(`http://127.0.0.1:${port}/callback`);
  });

  it("stops listening once it has the code", async () => {
    const browser = fakeBrowser(approve());
    await run(browser, tokenEndpoint(nonceOf(browser)));

    const redirectUri =
      browser.visits[0].authorizationUrl.searchParams.get("redirect_uri")!;
    await expect(fetch(redirectUri)).rejects.toThrow();
  });

  it("ignores requests for other paths", async () => {
    const statuses: number[] = [];
    const browser = fakeBrowser(approve());
    const openBrowser = vi.fn(async (url: string) => {
      const redirectUri = new URL(url).searchParams.get("redirect_uri")!;
      statuses.push(
        (await fetch(new URL("/favicon.ico", redirectUri))).status,
      );
      return browser.openBrowser(url);
    });

    await run({ ...browser, openBrowser }, tokenEndpoint(nonceOf(browser)));

    expect(statuses).toEqual([404]);
  });

  it("prints the URL, and says so when no browser opened", async () => {
    const print = vi.fn();
    const browser = fakeBrowser(approve());
    const openBrowser = vi.fn(async (url: string) => {
      await browser.openBrowser(url);
      return false;
    });

    await run({ ...browser, openBrowser }, tokenEndpoint(nonceOf(browser)), {
      print,
    });

    const output = print.mock.calls.map(([line]) => line).join("\n");
    expect(output).toMatch(/Couldn't open a browser/);
    expect(output).toContain(
      browser.visits[0].authorizationUrl.toString(),
    );
  });

  it("fails when the browser reports an error, and tells the browser", async () => {
    const browser = fakeBrowser((url) => ({
      error: "access_denied",
      state: url.searchParams.get("state")!,
    }));
    const fetchFn = vi.fn();

    await expect(run(browser, fetchFn)).rejects.toThrow(
      new LoginError("The request was denied in the browser."),
    );
    expect(browser.visits[0].page.status).toBe(400);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("fails on a state mismatch without exchanging the code", async () => {
    const browser = fakeBrowser(() => ({ code: "c", state: "forged" }));
    const fetchFn = vi.fn();

    await expect(run(browser, fetchFn)).rejects.toThrow(
      /different login request/,
    );
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("times out when the browser never comes back", async () => {
    await expect(
      loginWithBrowser({
        settings,
        openBrowser: async () => true,
        print: vi.fn(),
        fetchFn: vi.fn(),
        timeoutMs: 50,
      }),
    ).rejects.toThrow(/Timed out/);
  });

  it("explains a port that's already in use", async () => {
    const busy = createServer();
    await new Promise<void>((resolve) => busy.listen(0, "127.0.0.1", resolve));
    const port = (busy.address() as AddressInfo).port;
    const openBrowser = vi.fn();
    try {
      await expect(
        loginWithBrowser({
          settings,
          openBrowser,
          print: vi.fn(),
          callbackPort: port,
        }),
      ).rejects.toThrow(`Port ${port} on 127.0.0.1 is already in use`);
      expect(openBrowser).not.toHaveBeenCalled();
    } finally {
      await new Promise<void>((resolve) => busy.close(() => resolve()));
    }
  });

  it("reports an error from the token endpoint", async () => {
    const browser = fakeBrowser(approve());
    const fetchFn = vi.fn(async () =>
      jsonResponse(
        { error: "invalid_grant", error_description: "unknown code" },
        400,
      ),
    );

    await expect(run(browser, fetchFn)).rejects.toThrow(
      new LoginError(
        "Rollbar refused to issue tokens: invalid_grant (unknown code).",
      ),
    );
  });

  describe("checks the tokens", () => {
    async function failsWith(
      overrides: (nonce: string) => Record<string, unknown>,
      message: RegExp,
    ) {
      const browser = fakeBrowser(approve());
      const fetchFn = vi.fn(async () =>
        jsonResponse({
          access_token: "access",
          token_type: "Bearer",
          expires_in: 900,
          refresh_token: "refresh",
          ...overrides(nonceOf(browser)()),
        }),
      );
      await expect(run(browser, fetchFn)).rejects.toThrow(message);
    }

    it("requires an ID token", () =>
      failsWith(() => ({}), /no ID token/));

    it("requires the ID token to be a JWT", () =>
      failsWith(() => ({ id_token: "opaque" }), /isn't a JWT/));

    it("requires the nonce it sent", () =>
      failsWith(
        () => ({ id_token: makeIdToken("another nonce") }),
        /nonce mismatch/,
      ));

    it("requires the issuer", () =>
      failsWith(
        (nonce) => ({
          id_token: makeIdToken(nonce, { iss: "https://evil.example" }),
        }),
        /issued by https:\/\/evil.example/,
      ));

    it("requires this client as the audience", () =>
      failsWith(
        (nonce) => ({ id_token: makeIdToken(nonce, { aud: "rollbar-cli" }) }),
        /for a different client/,
      ));

    it("refuses other audiences as well as this client", () =>
      failsWith(
        (nonce) => ({
          id_token: makeIdToken(nonce, { aud: ["rollbar-mcp", "rollbar-cli"] }),
        }),
        /for other clients as well as rollbar-mcp/,
      ));

    it("refuses a token authorized for another client", () =>
      failsWith(
        (nonce) => ({ id_token: makeIdToken(nonce, { azp: "rollbar-cli" }) }),
        /issued to a different client/,
      ));

    it("accepts an audience list of only this client", async () => {
      const browser = fakeBrowser(approve());
      const fetchFn = vi.fn(async () =>
        jsonResponse({
          access_token: "opaque-access",
          token_type: "bearer",
          expires_in: 60,
          id_token: makeIdToken(nonceOf(browser)(), {
            aud: ["rollbar-mcp"],
            azp: "rollbar-mcp",
          }),
        }),
      );
      const login = await run(browser, fetchFn);
      // An opaque access token has no account claim.
      expect(login.accountId).toBeUndefined();
      expect(login.refreshToken).toBeUndefined();
      expect(login.accessTokenExpiresAt).toBe(NOW + 60_000);
    });

    it("requires a subject", () =>
      failsWith(
        (nonce) => ({ id_token: makeIdToken(nonce, { sub: "" }) }),
        /names no user/,
      ));

    it("refuses an expired ID token", () =>
      failsWith(
        (nonce) => ({
          id_token: makeIdToken(nonce, { exp: NOW / 1000 - 3600 }),
        }),
        /has expired/,
      ));

    it("refuses a token type other than Bearer", () =>
      failsWith(
        (nonce) => ({ token_type: "mac", id_token: makeIdToken(nonce) }),
        /unexpected token type/,
      ));
  });

  it("takes the expiry from the access token when expires_in is missing", async () => {
    const browser = fakeBrowser(approve());
    const fetchFn = vi.fn(async () =>
      jsonResponse({
        access_token: makeJwt({ exp: NOW / 1000 + 120 }),
        token_type: "Bearer",
        id_token: makeIdToken(nonceOf(browser)()),
      }),
    );
    const login = await run(browser, fetchFn);
    expect(login.accessTokenExpiresAt).toBe(NOW + 120_000);
    expect(login.scope).toBe(settings.scope);
  });
});
