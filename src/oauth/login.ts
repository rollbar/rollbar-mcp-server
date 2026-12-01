import { createHash, randomBytes } from "node:crypto";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { exchangeAuthorization } from "@modelcontextprotocol/sdk/client/auth.js";
import { OAuthError } from "@modelcontextprotocol/sdk/server/auth/errors.js";
import type {
  OAuthMetadata,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { BrowserOpener } from "./browser.js";
import type { OAuthSettings } from "./settings.js";
import type { StoredLogin } from "./token-store.js";

const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;
// Tolerated difference between this computer's clock and the server's.
const CLOCK_SKEW_MS = 5 * 60 * 1000;

/** A login that failed for a reason the user can act on. */
export class LoginError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LoginError";
  }
}

export function pkceChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

/** A PKCE verifier (43 characters) and its S256 challenge. */
export function createPkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: pkceChallenge(verifier) };
}

function randomToken(): string {
  return randomBytes(32).toString("base64url");
}

/** The payload of a JWT, without checking its signature; null if it isn't one. */
export function decodeJwtPayload(
  token: string,
): Record<string, unknown> | null {
  const parts = token.split(".");
  if (parts.length !== 3) {
    return null;
  }
  try {
    const payload: unknown = JSON.parse(
      Buffer.from(parts[1], "base64url").toString("utf8"),
    );
    return payload !== null &&
      typeof payload === "object" &&
      !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function buildAuthorizationUrl(
  settings: OAuthSettings,
  request: {
    redirectUri: string;
    state: string;
    nonce: string;
    codeChallenge: string;
  },
): string {
  const url = new URL(settings.authorizationEndpoint);
  const params: Record<string, string> = {
    response_type: "code",
    client_id: settings.clientId,
    redirect_uri: request.redirectUri,
    scope: settings.scope,
    state: request.state,
    nonce: request.nonce,
    code_challenge: request.codeChallenge,
    code_challenge_method: "S256",
    resource: settings.resource,
    // Always show the consent page, so the user picks the account each time
    // they log in. Without it, consent recorded for one account skips the
    // page, and there would be no way to log in to a different one.
    prompt: "select_account",
  };
  for (const [name, value] of Object.entries(params)) {
    url.searchParams.set(name, value);
  }
  return url.toString();
}

// Text from the redirect is printed to the terminal; drop control characters.
export function printable(value: string): string {
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").slice(0, 300);
}

type CallbackOutcome = { code: string } | { error: string };

/** Checks the redirect's query: state first, then iss (RFC 9207), then the result. */
export function checkCallbackParams(
  params: URLSearchParams,
  expected: { state: string; issuer: string },
): CallbackOutcome {
  if (params.get("state") !== expected.state) {
    return {
      error:
        "The browser returned a response to a different login request. Run login again.",
    };
  }
  const iss = params.get("iss");
  if (iss !== null && iss !== expected.issuer) {
    return {
      error: `The response came from ${printable(iss)}, not ${expected.issuer}. Run login again.`,
    };
  }
  const error = params.get("error");
  if (error !== null) {
    if (error === "access_denied") {
      return { error: "The request was denied in the browser." };
    }
    const description = params.get("error_description");
    return {
      error: `Rollbar refused the request: ${printable(error)}${description ? ` (${printable(description)})` : ""}.`,
    };
  }
  const code = params.get("code");
  if (!code) {
    return {
      error: "The browser returned no authorization code. Run login again.",
    };
  }
  return { code };
}

function sendPage(
  res: ServerResponse,
  status: number,
  title: string,
  message: string,
): void {
  // Fixed text only: nothing from the query is echoed into the page.
  res.writeHead(status, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    Connection: "close",
  });
  res.end(
    `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head>` +
      `<body style="font-family: system-ui, sans-serif; margin: 15vh auto; max-width: 32rem; padding: 0 1rem">` +
      `<h1>${title}</h1><p>${message}</p></body></html>`,
  );
}

async function listenOnLoopback(server: Server, port: number): Promise<number> {
  await new Promise<void>((resolve, reject) => {
    const onError = (error: NodeJS.ErrnoException) => {
      reject(
        error.code === "EADDRINUSE"
          ? new LoginError(
              `Port ${port} on 127.0.0.1 is already in use. Choose another --callback-port.`,
            )
          : error,
      );
    };
    server.once("error", onError);
    // An IP literal, never "localhost", which DNS or a hosts file could point
    // elsewhere (RFC 8252 section 8.3).
    server.listen(port, "127.0.0.1", () => {
      server.off("error", onError);
      resolve();
    });
  });
  return (server.address() as AddressInfo).port;
}

interface PendingCallback {
  // Resolves with the authorization code.
  code: Promise<string>;
  // Stops waiting; for cleanup when the login fails before the callback.
  cancel: () => void;
}

function waitForCallback(
  server: Server,
  expected: { state: string; issuer: string },
  timeoutMs: number,
): PendingCallback {
  let settled = false;
  let timer: NodeJS.Timeout | undefined;
  const code = new Promise<string>((resolve, reject) => {
    timer = setTimeout(() => {
      settled = true;
      reject(
        new LoginError(
          `Timed out after ${Math.round(timeoutMs / 60000)} minutes waiting for the browser. Run login again.`,
        ),
      );
    }, timeoutMs);

    server.on("request", (req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (req.method !== "GET" || url.pathname !== "/callback") {
        res.writeHead(404, { Connection: "close" }).end();
        return;
      }
      if (settled) {
        sendPage(
          res,
          400,
          "Already finished",
          "This login has already finished. You can close this tab.",
        );
        return;
      }
      settled = true;
      clearTimeout(timer);
      const outcome = checkCallbackParams(url.searchParams, expected);
      if ("error" in outcome) {
        sendPage(
          res,
          400,
          "Login failed",
          "The login didn't complete. Return to the terminal for details.",
        );
        reject(new LoginError(outcome.error));
        return;
      }
      sendPage(
        res,
        200,
        "Authorization received",
        "You can close this tab. The terminal shows whether the login finished.",
      );
      resolve(outcome.code);
    });
  });
  // Nothing awaits the promise if the login fails before the callback.
  code.catch(() => undefined);
  return {
    code,
    cancel: () => {
      settled = true;
      clearTimeout(timer);
    },
  };
}

export function buildMetadata(settings: OAuthSettings): OAuthMetadata {
  return {
    issuer: settings.issuer,
    authorization_endpoint: settings.authorizationEndpoint,
    token_endpoint: settings.tokenEndpoint,
    revocation_endpoint: settings.revocationEndpoint,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
  };
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/**
 * Checks the ID token's claims. Its signature isn't checked: it came straight
 * from the token endpoint over TLS, which OpenID Connect Core section 3.1.3.7
 * accepts in place of one.
 */
function checkIdToken(
  claims: Record<string, unknown>,
  expected: { issuer: string; clientId: string; nonce: string; now: number },
): void {
  if (claims.iss !== expected.issuer) {
    throw new LoginError(
      `The ID token was issued by ${String(claims.iss)}, not ${expected.issuer}.`,
    );
  }
  // This client trusts no other audience, so this must be the only one, and
  // the authorized party, if named, must be this client too.
  const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!audience.includes(expected.clientId)) {
    throw new LoginError(
      `The ID token is for a different client, not ${expected.clientId}.`,
    );
  }
  if (audience.length > 1) {
    throw new LoginError(
      `The ID token is for other clients as well as ${expected.clientId}.`,
    );
  }
  if (claims.azp !== undefined && claims.azp !== expected.clientId) {
    throw new LoginError(
      `The ID token was issued to a different client, not ${expected.clientId}.`,
    );
  }
  if (claims.nonce !== expected.nonce) {
    throw new LoginError(
      "The ID token doesn't match this login request (nonce mismatch). Run login again.",
    );
  }
  if (typeof claims.sub !== "string" || claims.sub.length === 0) {
    throw new LoginError("The ID token names no user.");
  }
  if (
    typeof claims.exp !== "number" ||
    claims.exp * 1000 < expected.now - CLOCK_SKEW_MS
  ) {
    throw new LoginError(
      "The ID token has expired. Check that this computer's clock is right.",
    );
  }
}

export function checkTokenType(tokens: OAuthTokens): void {
  if (tokens.token_type.toLowerCase() !== "bearer") {
    throw new LoginError(
      `Rollbar issued an unexpected token type, "${printable(tokens.token_type)}".`,
    );
  }
}

/** When a just-issued access token expires, in epoch milliseconds. */
export function accessTokenExpiry(
  tokens: OAuthTokens,
  issuedAt: number,
): number {
  if (tokens.expires_in !== undefined) {
    return issuedAt + tokens.expires_in * 1000;
  }
  const exp = decodeJwtPayload(tokens.access_token)?.exp;
  // Unknown: treat it as expired, so it's refreshed before it's used.
  return typeof exp === "number" ? exp * 1000 : issuedAt;
}

export interface BrowserLoginOptions {
  settings: OAuthSettings;
  openBrowser: BrowserOpener;
  print: (message: string) => void;
  // 0, the default, lets the OS pick a free port.
  callbackPort?: number;
  timeoutMs?: number;
  fetchFn?: FetchLike;
  now?: () => number;
}

/**
 * Runs the authorization code flow with PKCE through the system browser and
 * a loopback redirect (RFC 8252), and returns the login to store.
 */
export async function loginWithBrowser(
  options: BrowserLoginOptions,
): Promise<StoredLogin> {
  const { settings, print } = options;
  const now = options.now ?? Date.now;
  const pkce = createPkcePair();
  const state = randomToken();
  const nonce = randomToken();

  const server = createServer();
  let callback: PendingCallback | undefined;
  let code: string;
  let redirectUri: string;
  try {
    const port = await listenOnLoopback(server, options.callbackPort ?? 0);
    redirectUri = `http://127.0.0.1:${port}/callback`;
    callback = waitForCallback(
      server,
      { state, issuer: settings.issuer },
      options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    );

    const authorizationUrl = buildAuthorizationUrl(settings, {
      redirectUri,
      state,
      nonce,
      codeChallenge: pkce.challenge,
    });
    const opened = await options.openBrowser(authorizationUrl);
    print(
      opened
        ? "Opened your browser to log in to Rollbar. If it didn't open, visit this URL on this computer:"
        : "Couldn't open a browser. Visit this URL on this computer to log in to Rollbar:",
    );
    print(`\n  ${authorizationUrl}\n`);
    print("Waiting for you to approve the request in the browser...");

    code = await callback.code;
  } finally {
    callback?.cancel();
    // Stop listening. The callback's page goes out with Connection: close, so
    // its socket ends once the page is sent; closing it now could cut the
    // page off. Idle keep-alive sockets the browser opened go now, and
    // anything still open a second later, so none keeps the process running.
    server.close();
    server.closeIdleConnections();
    setTimeout(() => server.closeAllConnections(), 1000).unref();
  }

  let tokens;
  try {
    tokens = await exchangeAuthorization(settings.issuer, {
      metadata: buildMetadata(settings),
      clientInformation: { client_id: settings.clientId },
      authorizationCode: code,
      codeVerifier: pkce.verifier,
      redirectUri,
      // A string, so it's sent exactly as configured: a URL object would
      // gain a trailing slash, which the server would refuse.
      resource: settings.resource,
      fetchFn: options.fetchFn,
    });
  } catch (error) {
    if (error instanceof OAuthError) {
      throw new LoginError(
        `Rollbar refused to issue tokens: ${error.errorCode}${error.message ? ` (${printable(error.message)})` : ""}.`,
      );
    }
    throw error;
  }

  checkTokenType(tokens);
  if (!tokens.id_token) {
    throw new LoginError("Rollbar issued no ID token.");
  }
  const idClaims = decodeJwtPayload(tokens.id_token);
  if (!idClaims) {
    throw new LoginError("Rollbar issued an ID token that isn't a JWT.");
  }
  const issuedAt = now();
  checkIdToken(idClaims, {
    issuer: settings.issuer,
    clientId: settings.clientId,
    nonce,
    now: issuedAt,
  });

  const accessClaims = decodeJwtPayload(tokens.access_token) ?? {};
  const accountId =
    typeof accessClaims.rollbar_account_id === "number" &&
    Number.isInteger(accessClaims.rollbar_account_id)
      ? accessClaims.rollbar_account_id
      : undefined;

  return {
    version: 1,
    issuer: settings.issuer,
    clientId: settings.clientId,
    accessToken: tokens.access_token,
    accessTokenExpiresAt: accessTokenExpiry(tokens, issuedAt),
    refreshToken: tokens.refresh_token,
    // Absent means the requested scopes were granted (RFC 6749 section 5.1).
    scope: tokens.scope ?? settings.scope,
    accountId,
    user: {
      id: idClaims.sub as string,
      username: optionalString(idClaims.preferred_username),
      email: optionalString(idClaims.email),
    },
    createdAt: issuedAt,
  };
}
