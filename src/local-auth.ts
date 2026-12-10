// The stdio server's credentials: the stored login, and the tokens in the
// config file or environment. A login is used in place of any configured
// token while it lasts; when it ends, the configured tokens are used again.

import { RollbarAuth, type Credentials, type OAuthSource } from "./auth.js";
import {
  DEFAULT_ROLLBAR_API_BASE,
  exitWithError,
  loadConfig,
} from "./config.js";
import { LOGIN_COMMAND } from "./oauth/settings.js";
import { StoredLogin } from "./oauth/stored-login.js";

export interface LocalLogin extends OAuthSource {
  exists(): Promise<boolean>;
}

export interface LocalCredentials {
  credentials: Credentials;
  login: LocalLogin;
}

// A login file that can't be read still counts: every tool call then reports
// what's wrong with it, rather than the server refusing to start.
function hasLogin(login: LocalLogin): Promise<boolean> {
  return login.exists().catch(() => true);
}

/**
 * Reads the configured tokens and finds the stored login. Exits when there
 * are neither, or when the config or the OAuth settings are invalid.
 */
export async function loadLocalCredentials(
  login?: LocalLogin,
): Promise<LocalCredentials> {
  let storedLogin = login;
  if (!storedLogin) {
    try {
      storedLogin = StoredLogin.fromEnvironment();
    } catch (error) {
      return exitWithError(
        error instanceof Error ? error.message : String(error),
      );
    }
  }
  const credentials = loadConfig();
  if (!credentials && !(await hasLogin(storedLogin))) {
    return exitWithError(
      `Error: No Rollbar configuration found. Run "${LOGIN_COMMAND}" to log in, or set ROLLBAR_USER_ACCESS_TOKEN, ROLLBAR_ACCESS_TOKEN or ROLLBAR_ACCOUNT_ACCESS_TOKEN, or create .rollbar-mcp.json (in cwd or home), or set ROLLBAR_CONFIG_FILE.`,
    );
  }
  return {
    credentials: credentials ?? {
      projects: [],
      apiBase: DEFAULT_ROLLBAR_API_BASE,
    },
    login: storedLogin,
  };
}

/** A RollbarAuth for one server, which notes whether there's a login now. */
export async function createLocalAuth({
  credentials,
  login,
}: LocalCredentials): Promise<RollbarAuth> {
  return new RollbarAuth(credentials, {
    oauth: login,
    loggedIn: await hasLogin(login),
  });
}
