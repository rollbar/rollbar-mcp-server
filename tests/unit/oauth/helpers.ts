import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { vi } from "vitest";

export const ISSUER = "https://rollbar.com";
export const CLIENT_ID = "rollbar-mcp";
export const NOW = Date.parse("2026-11-30T12:00:00.000Z");

/** An unsigned JWT; the client never checks signatures. */
export function makeJwt(payload: Record<string, unknown>): string {
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "RS256", typ: "JWT" })}.${encode(payload)}.c2ln`;
}

export function makeIdToken(
  nonce: string,
  overrides: Record<string, unknown> = {},
): string {
  return makeJwt({
    iss: ISSUER,
    sub: "rollbar-7",
    aud: CLIENT_ID,
    nonce,
    preferred_username: "alice",
    name: "alice",
    email: "alice@example.com",
    exp: NOW / 1000 + 900,
    iat: NOW / 1000,
    token_use: "id",
    ...overrides,
  });
}

export function makeAccessToken(overrides: Record<string, unknown> = {}) {
  return makeJwt({
    iss: ISSUER,
    sub: "rollbar-7",
    aud: "https://api.rollbar.com",
    rollbar_account_id: 42,
    scope: "read write",
    token_use: "access",
    exp: NOW / 1000 + 900,
    ...overrides,
  });
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

export async function makeTempDir(): Promise<{
  dir: string;
  cleanup: () => Promise<void>;
}> {
  const dir = await mkdtemp(path.join(tmpdir(), "rollbar-oauth-test-"));
  return { dir, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

export interface CapturedRedirect {
  authorizationUrl: URL;
  // The response the callback server gave the browser.
  page: Response;
}

/**
 * A browser that "approves" the request: it follows the authorization URL's
 * redirect_uri with the given query, the way the authorization server would
 * send it back.
 */
export function fakeBrowser(
  respond: (authorizationUrl: URL) => Record<string, string>,
) {
  const visits: CapturedRedirect[] = [];
  const openBrowser = vi.fn(async (url: string) => {
    const authorizationUrl = new URL(url);
    const redirect = new URL(authorizationUrl.searchParams.get("redirect_uri")!);
    for (const [name, value] of Object.entries(respond(authorizationUrl))) {
      redirect.searchParams.set(name, value);
    }
    const page = await fetch(redirect);
    visits.push({ authorizationUrl, page });
    return true;
  });
  return { openBrowser, visits };
}

/** The query an approving authorization server sends back. */
export function approve(code = "auth-code-1") {
  return (authorizationUrl: URL) => ({
    code,
    state: authorizationUrl.searchParams.get("state")!,
    iss: ISSUER,
  });
}

/** A token endpoint that issues tokens for the authorize request's nonce. */
export function tokenEndpoint(
  getNonce: () => string,
  overrides: Record<string, unknown> = {},
) {
  return vi.fn(async (_url: string | URL, _init?: RequestInit) =>
    jsonResponse({
      access_token: makeAccessToken(),
      token_type: "Bearer",
      expires_in: 900,
      refresh_token: "refresh-1",
      id_token: makeIdToken(getNonce()),
      scope: "openid profile email offline_access read write",
      ...overrides,
    }),
  );
}
