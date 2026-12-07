// Terminal commands for the OAuth login. Nothing here may import ../config.js:
// it exits the process when no token is configured, which is exactly when
// someone runs `login`.

import path from "node:path";
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js";
import { openSystemBrowser, type BrowserOpener } from "./browser.js";
import { loginWithBrowser } from "./login.js";
import {
  getOAuthSettings,
  LOGIN_COMMAND,
  type OAuthSettings,
} from "./settings.js";
import {
  getTokenFilePath,
  TokenStore,
  type StoredLogin,
} from "./token-store.js";

export const OAUTH_COMMANDS = ["login", "logout", "status"] as const;
export type OAuthCommand = (typeof OAUTH_COMMANDS)[number];

export function isOAuthCommand(
  value: string | undefined,
): value is OAuthCommand {
  return (OAUTH_COMMANDS as readonly string[]).includes(value ?? "");
}

const USAGE = `Usage: rollbar-mcp-server [login [--callback-port <port>] | logout | status]

With no command, runs the MCP server over stdio.

  login    Log in to Rollbar in the browser and store the tokens.
             --callback-port <port>  Take the browser's redirect on this port,
                                     for example one forwarded over SSH.
  logout   Revoke the stored login and delete it.
  status   Show the stored login.`;

export interface CommandContext {
  env: NodeJS.ProcessEnv;
  out: (message: string) => void;
  err: (message: string) => void;
  openBrowser: BrowserOpener;
  fetchFn: FetchLike;
  now: () => number;
}

function defaultContext(): CommandContext {
  return {
    env: process.env,
    out: (message) => console.log(message),
    err: (message) => console.error(message),
    openBrowser: openSystemBrowser,
    fetchFn: fetch,
    now: Date.now,
  };
}

class UsageError extends Error {}

function parseLoginArgs(args: string[]): { callbackPort?: number } {
  let callbackPort: number | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    let value: string | undefined;
    if (arg === "--callback-port") {
      value = args[++i];
    } else if (arg.startsWith("--callback-port=")) {
      value = arg.slice("--callback-port=".length);
    } else {
      throw new UsageError(`Unknown option "${arg}".`);
    }
    const port = Number(value);
    if (!value || !/^\d+$/.test(value) || port < 1 || port > 65535) {
      throw new UsageError(
        "--callback-port must be a port number from 1 to 65535.",
      );
    }
    callbackPort = port;
  }
  return { callbackPort };
}

function describeUser(login: StoredLogin): string {
  const { username, email, id } = login.user;
  if (username && email) {
    return `${username} (${email})`;
  }
  return username ?? email ?? id;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Revokes the login's grant (RFC 7009); either token revokes all of it.
 * Returns why it failed, or undefined on success.
 */
async function revokeLogin(
  settings: OAuthSettings,
  login: StoredLogin,
  fetchFn: FetchLike,
): Promise<string | undefined> {
  const [token, hint] = login.refreshToken
    ? [login.refreshToken, "refresh_token"]
    : [login.accessToken, "access_token"];
  try {
    const response = await fetchFn(settings.revocationEndpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: new URLSearchParams({
        token,
        token_type_hint: hint,
        client_id: settings.clientId,
      }),
    });
    if (response.ok) {
      return undefined;
    }
    let detail = `HTTP ${response.status}`;
    try {
      const body = (await response.json()) as { error?: unknown };
      if (typeof body.error === "string") {
        detail += `, ${body.error}`;
      }
    } catch {
      // Not JSON; the status is enough.
    }
    return detail;
  } catch (error) {
    return errorMessage(error);
  }
}

async function login(
  args: string[],
  settings: OAuthSettings,
  store: TokenStore,
  ctx: CommandContext,
): Promise<number> {
  const { callbackPort } = parseLoginArgs(args);
  try {
    await store.assertWritable();
  } catch (error) {
    throw new Error(
      `Can't save a login in ${path.dirname(store.filePath)}: ${errorMessage(error)}. Set ROLLBAR_CONFIG_DIR to a directory you can write to.`,
    );
  }
  const result = await loginWithBrowser({
    settings,
    openBrowser: ctx.openBrowser,
    print: ctx.out,
    callbackPort,
    fetchFn: ctx.fetchFn,
    now: ctx.now,
  });
  // Read what's replaced only now, under the lock: a refresh or another
  // login may have changed it while the browser was open.
  const previous = await store.withLock(async (signal) => {
    let current: StoredLogin | null = null;
    try {
      current = await store.read();
    } catch {
      // Unreadable; the new login replaces it.
    }
    signal.throwIfAborted();
    await store.write(result);
    return current;
  });

  // The replaced login can't be used any more, so end its grant too.
  if (previous) {
    const failure = await revokeLogin(settings, previous, ctx.fetchFn);
    if (failure) {
      ctx.err(
        `Couldn't revoke the previous login (${failure}). Rollbar keeps it until it expires.`,
      );
    }
  }

  const account =
    result.accountId !== undefined ? ` in account ${result.accountId}` : "";
  ctx.out(`Logged in to Rollbar as ${describeUser(result)}${account}.`);
  ctx.out(`Tokens are stored in ${store.filePath}.`);
  if (!result.refreshToken) {
    ctx.out(
      "Rollbar issued no refresh token, so this login ends when its access token expires.",
    );
  }
  return 0;
}

async function logout(
  settings: OAuthSettings,
  store: TokenStore,
  ctx: CommandContext,
): Promise<number> {
  if ((await store.read().catch(() => undefined)) === null) {
    // Nothing stored; don't create the directory just to lock it.
    ctx.out("Not logged in to Rollbar.");
    return 0;
  }
  // Under the lock, so a refresh in progress finishes first and the
  // tokens revoked are the latest.
  const removed = await store.withLock(async (signal) => {
    let stored: StoredLogin | null = null;
    try {
      stored = await store.read();
    } catch {
      // Unreadable, so it can't be revoked; it's deleted all the same.
    }
    signal.throwIfAborted();
    return { stored, deleted: await store.delete() };
  });
  if (!removed.deleted) {
    ctx.out("Not logged in to Rollbar.");
    return 0;
  }
  if (removed.stored) {
    const failure = await revokeLogin(settings, removed.stored, ctx.fetchFn);
    if (failure) {
      ctx.err(
        `Couldn't revoke the login with Rollbar (${failure}). Rollbar keeps it until it expires.`,
      );
    }
  }
  ctx.out(`Logged out of Rollbar and deleted ${store.filePath}.`);
  return 0;
}

async function status(store: TokenStore, ctx: CommandContext): Promise<number> {
  let stored: StoredLogin | null;
  try {
    stored = await store.read();
  } catch (error) {
    ctx.err(
      `${errorMessage(error)} Run "rollbar-mcp-server logout" to delete it, then log in again.`,
    );
    return 1;
  }
  if (!stored) {
    ctx.out(`Not logged in to Rollbar. Run "${LOGIN_COMMAND}" to log in.`);
    return 1;
  }
  const expiresAt = new Date(stored.accessTokenExpiresAt).toISOString();
  ctx.out(`Logged in to ${stored.issuer} as ${describeUser(stored)}.`);
  if (stored.accountId !== undefined) {
    ctx.out(`  Account ID:    ${stored.accountId}`);
  }
  ctx.out(`  Scopes:        ${stored.scope ?? "(not recorded)"}`);
  ctx.out(
    `  Access token:  ${stored.accessTokenExpiresAt > ctx.now() ? "expires" : "expired"} ${expiresAt}`,
  );
  ctx.out(`  Refresh token: ${stored.refreshToken ? "stored" : "none"}`);
  ctx.out(`  Logged in:     ${new Date(stored.createdAt).toISOString()}`);
  ctx.out(`  Stored in:     ${store.filePath}`);
  return 0;
}

/** Runs a terminal command and returns the process exit code. */
export async function runOAuthCommand(
  command: OAuthCommand,
  args: string[],
  ctx: CommandContext = defaultContext(),
): Promise<number> {
  if (args.includes("--help") || args.includes("-h")) {
    ctx.out(USAGE);
    return 0;
  }
  try {
    if (command !== "login" && args.length > 0) {
      throw new UsageError(`"${command}" takes no options.`);
    }
    const settings = getOAuthSettings(ctx.env);
    const store = new TokenStore(getTokenFilePath(settings, ctx.env), settings);
    switch (command) {
      case "login":
        return await login(args, settings, store, ctx);
      case "logout":
        return await logout(settings, store, ctx);
      case "status":
        return await status(store, ctx);
    }
  } catch (error) {
    if (error instanceof UsageError) {
      ctx.err(`${error.message}\n\n${USAGE}`);
      return 2;
    }
    ctx.err(`Error: ${errorMessage(error)}`);
    return 1;
  }
}
