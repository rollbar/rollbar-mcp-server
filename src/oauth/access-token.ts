// Access tokens from the stored login, refreshed when they're about to expire.
//
// Every MCP client session runs its own server process, and they all share
// one stored login. Its refresh token is single use with no grace period: a
// second process refreshing with the same token ends the whole login. So a
// refresh only ever spends the refresh token in the file, read and replaced
// while holding the file's lock, and never one held in memory.

import {
  OAuthError,
  refreshAuthorization,
  type FetchLike,
} from "@modelcontextprotocol/client";
import {
  accessTokenExpiry,
  buildMetadata,
  checkTokenType,
  printable,
} from "./login.js";
import { LOGIN_COMMAND, type OAuthSettings } from "./settings.js";
import type { StoredLogin, TokenStore } from "./token-store.js";

// Refresh this long before the access token expires (they last 15 minutes),
// so a token isn't sent that expires on the way.
const REFRESH_MARGIN_MS = 60_000;
// The lock is held for the whole request, so other processes wait this long
// at most.
const REFRESH_TIMEOUT_MS = 30_000;

/** There's no usable login: the user has to run `login`. */
export class LoginRequiredError extends Error {
  constructor(message: string) {
    super(`${message} Run "${LOGIN_COMMAND}" to log in.`);
    this.name = "LoginRequiredError";
  }
}

function notLoggedIn(): never {
  throw new LoginRequiredError("Not logged in to Rollbar.");
}

export interface AccessTokenSourceOptions {
  fetchFn?: FetchLike;
  now?: () => number;
}

export class AccessTokenSource {
  private readonly fetchFn: FetchLike;
  private readonly now: () => number;

  constructor(
    private readonly settings: OAuthSettings,
    private readonly store: TokenStore,
    options: AccessTokenSourceOptions = {},
  ) {
    this.fetchFn = options.fetchFn ?? fetch;
    this.now = options.now ?? Date.now;
  }

  /**
   * An access token to call the API with. The file is read each time, so a
   * new login or a refresh by another process is picked up.
   *
   * `rejected` is a token the API has just answered 401 for: it's refreshed
   * even if it hasn't expired, unless the stored token has already changed.
   */
  async get(rejected?: string): Promise<string> {
    const stored = await this.read();
    if (this.isUsable(stored, rejected)) {
      return stored.accessToken;
    }
    return (await this.refreshHoldingLock(rejected)) ?? notLoggedIn();
  }

  /**
   * Like get(), but null when nobody is logged in, so a caller that goes on
   * without a login reads the file only once. Also null when the login is
   * removed while this waits to refresh it.
   */
  async getIfLoggedIn(): Promise<string | null> {
    const stored = await this.readIfAny();
    if (stored === null) {
      return null;
    }
    if (this.isUsable(stored, undefined)) {
      return stored.accessToken;
    }
    return this.refreshHoldingLock(undefined);
  }

  /** Null when another process logged out while this one waited. */
  private refreshHoldingLock(
    rejected: string | undefined,
  ): Promise<string | null> {
    return this.store.withLock(async (signal) => {
      // Another process may have refreshed while this one waited.
      const current = await this.readIfAny();
      if (current === null) {
        return null;
      }
      if (this.isUsable(current, rejected)) {
        return current.accessToken;
      }
      return (await this.refresh(current, signal)).accessToken;
    });
  }

  private isUsable(login: StoredLogin, rejected: string | undefined): boolean {
    return (
      login.accessToken !== rejected &&
      login.accessTokenExpiresAt - REFRESH_MARGIN_MS > this.now()
    );
  }

  private async readIfAny(): Promise<StoredLogin | null> {
    try {
      return await this.store.read();
    } catch (error) {
      throw new LoginRequiredError(
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  private async read(): Promise<StoredLogin> {
    return (await this.readIfAny()) ?? notLoggedIn();
  }

  /**
   * Throws unless the file can still be changed: the lock is held, and the
   * file still holds the refresh token this refresh spent. If the lock was
   * lost, another process may have refreshed or logged in since, and what it
   * stored must not be overwritten or deleted.
   */
  private async checkUnchanged(
    login: StoredLogin,
    signal: AbortSignal,
  ): Promise<void> {
    signal.throwIfAborted();
    const current = await this.store.read().catch(() => null);
    if (current?.refreshToken !== login.refreshToken) {
      throw new Error(
        "Another process changed the stored Rollbar login during the refresh. Try again.",
      );
    }
  }

  // Call holding the lock, with the login just read from the file.
  private async refresh(
    login: StoredLogin,
    signal: AbortSignal,
  ): Promise<StoredLogin> {
    if (!login.refreshToken) {
      throw new LoginRequiredError(
        "The Rollbar login has expired, and it has no refresh token.",
      );
    }
    let tokens;
    try {
      tokens = await refreshAuthorization(this.settings.issuer, {
        metadata: buildMetadata(this.settings),
        clientInformation: { client_id: this.settings.clientId },
        refreshToken: login.refreshToken,
        // A string, as for the code exchange: sent exactly as configured.
        resource: this.settings.resource,
        fetchFn: (url, init) =>
          this.fetchFn(url, {
            ...init,
            signal: AbortSignal.any([
              signal,
              AbortSignal.timeout(REFRESH_TIMEOUT_MS),
            ]),
          }),
      });
    } catch (error) {
      if (error instanceof OAuthError && error.code === "invalid_grant") {
        // The login has expired, been revoked, or had its refresh token used
        // twice. It can never work again.
        await this.checkUnchanged(login, signal);
        await this.store.delete();
        throw new LoginRequiredError(
          "The Rollbar login has ended: it expired or was revoked.",
        );
      }
      if (error instanceof OAuthError) {
        throw new Error(
          `Rollbar refused to refresh the login: ${error.code}${error.message ? ` (${printable(error.message)})` : ""}.`,
        );
      }
      throw new Error(
        `Couldn't refresh the Rollbar login: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    checkTokenType(tokens);

    const refreshed: StoredLogin = {
      ...login,
      accessToken: tokens.access_token,
      accessTokenExpiresAt: accessTokenExpiry(tokens, this.now()),
      // refreshAuthorization keeps the old one if none came back.
      refreshToken: tokens.refresh_token,
      // Absent means unchanged (RFC 6749 section 5.1).
      scope: tokens.scope ?? login.scope,
    };
    await this.checkUnchanged(login, signal);
    await this.store.write(refreshed);
    return refreshed;
  }
}
