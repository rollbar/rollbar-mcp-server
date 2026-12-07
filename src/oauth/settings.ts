// Where the OAuth login goes and what it asks for. Rollbar's authorization
// server serves its discovery documents only behind a feature flag evaluated
// for a signed-in user, which a CLI request never is, so the endpoints are
// built from the issuer instead of discovered.

import { assertSecureTokenEndpoint } from "@modelcontextprotocol/client";

export const OAUTH_CLIENT_ID = "rollbar-mcp";

// offline_access is what gets a refresh token on an OpenID Connect request.
// write doesn't imply read on Rollbar's API, so both are requested.
export const OAUTH_SCOPE = "openid profile email offline_access read write";

export const LOGIN_COMMAND = "npx -y @rollbar/mcp-server login";

const DEFAULT_ISSUER = "https://rollbar.com";
const DEFAULT_RESOURCE = "https://api.rollbar.com";

export interface OAuthSettings {
  // Compared byte for byte with the `iss` the server sends back.
  issuer: string;
  // Sent as `resource` on /authorize and /token; the server accepts only an
  // exact match.
  resource: string;
  clientId: string;
  scope: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  revocationEndpoint: string;
}

function readUrlSetting(
  env: NodeJS.ProcessEnv,
  name: string,
  fallback: string,
): string {
  const raw = env[name]?.trim();
  if (!raw) {
    return fallback;
  }
  const value = raw.replace(/\/+$/, "");
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`${name} must be an http(s) URL, got "${raw}".`);
  }
  if (!["https:", "http:"].includes(parsed.protocol)) {
    throw new Error(`${name} must be an http(s) URL, got "${raw}".`);
  }
  return value;
}

/**
 * ROLLBAR_OAUTH_ISSUER and ROLLBAR_OAUTH_RESOURCE point the login at another
 * Rollbar environment; production needs neither.
 */
export function getOAuthSettings(
  env: NodeJS.ProcessEnv = process.env,
): OAuthSettings {
  const issuer = readUrlSetting(env, "ROLLBAR_OAUTH_ISSUER", DEFAULT_ISSUER);
  const resource = readUrlSetting(
    env,
    "ROLLBAR_OAUTH_RESOURCE",
    DEFAULT_RESOURCE,
  );
  const tokenEndpoint = `${issuer}/oauth2/token`;
  // The SDK won't send a token request without TLS, except to a loopback
  // host. Refuse such an issuer now, not after the user has consented in the
  // browser.
  try {
    assertSecureTokenEndpoint(new URL(tokenEndpoint));
  } catch {
    throw new Error(
      `ROLLBAR_OAUTH_ISSUER must use https unless it's on localhost, got "${issuer}".`,
    );
  }
  return {
    issuer,
    resource,
    clientId: OAUTH_CLIENT_ID,
    scope: OAUTH_SCOPE,
    authorizationEndpoint: `${issuer}/oauth2/authorize`,
    tokenEndpoint,
    revocationEndpoint: `${issuer}/oauth2/revoke`,
  };
}
