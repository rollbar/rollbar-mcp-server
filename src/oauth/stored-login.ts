// The stored login (see `login`) as the credential tool calls send. Every
// tool call reads the file again, so a login, logout or refresh by another
// process is picked up without restarting the server.

import type { ApiAccess } from "../auth.js";
import { AccessTokenSource } from "./access-token.js";
import {
  getOAuthSettings,
  LOGIN_COMMAND,
  type OAuthSettings,
} from "./settings.js";
import { getTokenFilePath, TokenStore } from "./token-store.js";

export class StoredLogin {
  // The API the login's tokens are for. They're sent nowhere else, whatever
  // ROLLBAR_API_BASE or the config file says.
  readonly apiBase: string;
  readonly loginCommand = LOGIN_COMMAND;

  constructor(
    private readonly store: TokenStore,
    private readonly tokens: AccessTokenSource,
    settings: Pick<OAuthSettings, "resource">,
  ) {
    this.apiBase = `${settings.resource}/api/1`;
  }

  /** The login for ROLLBAR_OAUTH_ISSUER (production by default). */
  static fromEnvironment(env: NodeJS.ProcessEnv = process.env): StoredLogin {
    const settings = getOAuthSettings(env);
    const store = new TokenStore(getTokenFilePath(settings, env), settings);
    return new StoredLogin(
      store,
      new AccessTokenSource(settings, store),
      settings,
    );
  }

  /** Whether there's a stored login. Throws if its file can't be read. */
  async exists(): Promise<boolean> {
    return (await this.store.read()) !== null;
  }

  /**
   * The access to call the API with, or null when nobody is logged in.
   * Throws when there is a login that can't be used: its file can't be read,
   * or it ended when it was refreshed. Refreshing deletes an ended login, so
   * the next call finds none.
   */
  async access(): Promise<ApiAccess | null> {
    const token = await this.tokens.getIfLoggedIn();
    if (token === null) {
      return null;
    }
    // A token renewed during this tool call is sent by its later requests
    // too, rather than each of them being refused first.
    let current = token;
    return {
      token,
      tokenType: "oauth",
      apiBase: this.apiBase,
      renew: async (rejected) => (current = await this.tokens.get(rejected)),
      currentToken: () => current,
    };
  }
}
