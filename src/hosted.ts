// The hosted MCP server: `@rollbar/mcp-server/hosted`. The host (moxapi)
// authenticates each MCP request, then hands it to the handler with the
// verified token in `authInfo`. Every request gets its own server, built for
// that caller, and the tools call the API with the caller's token unchanged.
//
// Importing this module does nothing: it reads no config file or
// environment, sets no global fetch dispatcher, and serves nothing. It has no
// top-level await, so CommonJS can require() it, on a Node that can require()
// an ES module: 20.19 or later, or 22.12 or later.

import {
  createMcpHandler,
  type AuthInfo,
  type McpHttpHandler,
  type McpServer,
} from "@modelcontextprotocol/server";
import { RollbarAuth, type ApiAccess, type AuthTokenType } from "./auth.js";
import { createServer } from "./server-factory.js";
import type { ToolCallEvent } from "./tools/index.js";

export { TOOL_SCOPES, type Scope, type ToolName } from "./tools/scopes.js";
export type { AuthTokenType, ToolCallEvent };

/** The caller of one MCP request. */
export interface HostedCaller {
  /** The token the host verified, unchanged. */
  token: string;
  /**
   * What kind of token it is. An "oauth" access token is sent as
   * `Authorization: Bearer`, the others in X-Rollbar-Access-Token. "account"
   * covers a user-scoped account token too, which the host may not be able
   * to tell apart.
   */
  tokenType: AuthTokenType;
  /** The scopes the token has. */
  scopes: readonly string[];
  /**
   * A project token's project name, from `extra.projectName`. Callers can
   * then name the project; without it, it's called "default".
   */
  projectName?: string;
}

/** Sends one API request for the MCP request `request`. */
export type HostedFetch = (
  url: string,
  init: RequestInit | undefined,
  request: Request | undefined,
) => Promise<Response>;

/** The `authInfo` onToolCall gets: all of it but the token. */
export type ToolCallAuthInfo = Omit<AuthInfo, "token">;

export interface HostedOptions {
  /** The API the tools call, e.g. `http://127.0.0.1:3000/api/1`. */
  apiBase: string;
  /**
   * Sends each API request. It also gets the MCP request being served, so
   * the host can copy that request's client-address headers onto it.
   * Defaults to the global fetch.
   */
  fetch?: HostedFetch;
  /**
   * Called after each tool call, with the caller's `authInfo` minus its
   * token, so the event can be logged as it is.
   */
  onToolCall?: (event: ToolCallEvent & { authInfo?: ToolCallAuthInfo }) => void;
  /** Errors outside a request's answer, and refused requests. Reporting only. */
  onerror?: (error: Error) => void;
}

const TOKEN_TYPES: readonly AuthTokenType[] = [
  "oauth",
  "project",
  "account",
  "user",
];

/**
 * The caller the host put in `authInfo`: `token`, `scopes`, and
 * `extra.tokenType`, and for a project token, optionally
 * `extra.projectName`. Throws if any is missing or malformed, which is the
 * host's bug.
 */
export function callerFromAuthInfo(
  authInfo: AuthInfo | undefined,
): HostedCaller {
  const tokenType = authInfo?.extra?.tokenType;
  if (
    !authInfo?.token ||
    !Array.isArray(authInfo.scopes) ||
    !TOKEN_TYPES.includes(tokenType as AuthTokenType)
  ) {
    throw new Error(
      "The hosted MCP server needs authInfo with the verified token, its scopes, and extra.tokenType (oauth, project, account or user).",
    );
  }
  const projectName = authInfo.extra?.projectName;
  if (
    projectName !== undefined &&
    (typeof projectName !== "string" || projectName === "")
  ) {
    throw new Error(
      "The hosted MCP server's authInfo.extra.projectName must be the project token's project name, when it's given.",
    );
  }
  return {
    token: authInfo.token,
    tokenType: tokenType as AuthTokenType,
    scopes: authInfo.scopes,
    ...(projectName !== undefined && { projectName }),
  };
}

// The fields are named, rather than copied minus the token, so nothing the
// SDK adds later reaches a log unseen.
function withoutToken(authInfo: AuthInfo): ToolCallAuthInfo {
  const { clientId, scopes, expiresAt, resource, resourceMetadataUrl, extra } =
    authInfo;
  return { clientId, scopes, expiresAt, resource, resourceMetadataUrl, extra };
}

function authFor(
  caller: HostedCaller,
  apiBase: string,
  fetch: ApiAccess["fetch"],
): RollbarAuth {
  const { token } = caller;
  switch (caller.tokenType) {
    case "oauth": {
      const access: ApiAccess = {
        token,
        tokenType: "oauth",
        apiBase,
        hosted: true,
        ...(fetch && { fetch }),
      };
      return new RollbarAuth(
        { projects: [], apiBase },
        {
          oauth: { access: () => Promise.resolve(access) },
          loggedIn: true,
          hosted: true,
        },
      );
    }
    case "user":
    case "account":
      // Treated as a user-scoped token either way, so the tools that need
      // one (agent tasks, comments) call the API, which knows whether the
      // token has a user and refuses it if not. moxapi doesn't load an
      // account token's user, so it can't say which it is.
      return new RollbarAuth(
        { projects: [], userToken: token, apiBase },
        { fetch, hosted: true },
      );
    case "project":
      // A project token reaches only its own project, so the project param
      // can be left out.
      return new RollbarAuth(
        {
          projects: [{ name: caller.projectName ?? "default", token, apiBase }],
          apiBase,
        },
        { fetch, hosted: true },
      );
  }
}

/**
 * One request's MCP server, for `caller`:
 * - The tools call `options.apiBase` with the caller's token.
 * - An OAuth caller sees every tool, and calling one its token lacks a scope
 *   for gets a 403 insufficient_scope challenge, so the client can ask the
 *   user for it. An API token can't get more scopes, so tools it lacks a
 *   scope for are left out, and so are the tools that act as a user, for a
 *   project token.
 * - Nothing is written to disk, and replays aren't kept in memory.
 */
export function createHostedServer(
  caller: HostedCaller,
  options: HostedOptions & { request?: Request; authInfo?: AuthInfo },
): McpServer {
  const { fetch: hostFetch, request, authInfo, onToolCall } = options;
  const apiBase = options.apiBase.replace(/\/+$/, "");
  const fetch =
    hostFetch &&
    ((url: string, init?: RequestInit) => hostFetch(url, init, request));
  return createServer(authFor(caller, apiBase, fetch), {
    hosted: true,
    scopes: caller.scopes,
    scopeChallenges: caller.tokenType === "oauth",
    // A project token has no user, so the tools that act as one could only
    // fail.
    withoutUser: caller.tokenType === "project",
    onToolCall:
      onToolCall &&
      ((event) =>
        onToolCall({
          ...event,
          authInfo: authInfo && withoutToken(authInfo),
        })),
  });
}

/**
 * The HTTP handler for the MCP endpoint. Call its `fetch(request, {
 * authInfo })` with the verified caller (see callerFromAuthInfo); on Node,
 * wrap it with `toNodeHandler()` from `@modelcontextprotocol/node`.
 *
 * It's stateless: 2026-07-28 requests are answered with JSON, and a
 * 2025-era client's requests are each served by a new server, without a
 * session. So any replica can answer any request.
 */
export function createHostedHandler(options: HostedOptions): McpHttpHandler {
  return createMcpHandler(
    ({ authInfo, requestInfo }) =>
      createHostedServer(callerFromAuthInfo(authInfo), {
        ...options,
        request: requestInfo,
        authInfo,
      }),
    { legacy: "stateless", responseMode: "json", onerror: options.onerror },
  );
}
