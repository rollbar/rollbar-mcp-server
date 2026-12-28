import type { ApiAccess } from "../auth.js";
import { getUserAgent } from "../config.js";

/**
 * Longest one Rollbar API request may take, reading the body included. Every
 * tool goes through sendWithAccess, and several share the projects lookup, so
 * without a limit one stalled response would hang them all.
 */
export const REQUEST_TIMEOUT_MS = 60_000;

type RequestAccess = Pick<
  ApiAccess,
  "token" | "tokenType" | "renew" | "currentToken" | "fetch" | "hosted"
>;

/**
 * The header that carries a token to the API. A request carries exactly one:
 * an OAuth access token never goes in X-Rollbar-Access-Token, where the API
 * would take it for an API token.
 */
export function authHeaders(
  access: Pick<ApiAccess, "token" | "tokenType">,
): Record<string, string> {
  return access.tokenType === "oauth"
    ? { Authorization: `Bearer ${access.token}` }
    : { "X-Rollbar-Access-Token": access.token };
}

/**
 * Sends a request with `access`'s token. When the API refuses a stored
 * login's token (401), the login is refreshed and the request sent once
 * more: a 401 means the API didn't act on it, so even a POST is safe to
 * repeat. An ended login throws, telling the user to log in again.
 */
export async function sendWithAccess(
  url: string,
  access: RequestAccess,
  init: Omit<RequestInit, "headers"> & {
    headers?: Record<string, string>;
  } = {},
): Promise<Response> {
  const fetchFn = access.fetch ?? fetch;
  const send = async (token: string) => {
    // A fetch signal also covers reading the body, so a response that stalls
    // or keeps dripping fails here instead of hanging the tool call.
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    try {
      return await fetchFn(url, {
        ...init,
        signal: init.signal ? AbortSignal.any([init.signal, timeout]) : timeout,
        headers: {
          ...init.headers,
          ...authHeaders({ token, tokenType: access.tokenType }),
        },
      });
    } catch (error) {
      if (timeout.aborted) {
        throw new Error(
          `Rollbar API request timed out after ${REQUEST_TIMEOUT_MS / 1000}s: ${url}`,
        );
      }
      throw error;
    }
  };
  const token = access.currentToken?.() ?? access.token;
  const response = await send(token);
  if (response.status !== 401 || !access.renew) {
    return response;
  }
  let renewed: string;
  try {
    renewed = await access.renew(token);
  } catch (error) {
    await discardBody(response);
    throw error;
  }
  if (renewed === token) {
    return response;
  }
  await discardBody(response);
  return send(renewed);
}

async function discardBody(response: Response): Promise<void> {
  await response.body?.cancel().catch(() => {});
}

// Builds a short, actionable hint appended to 401/403 error messages,
// naming the most likely cause instead of leaving the caller with a bare
// "Unauthorized"/"Forbidden". This is best-effort guidance based on the
// endpoint and tool involved — it never changes the underlying error.
//
// A hosted server's caller doesn't configure tokens, so it's told what the
// token needs, but not where to set one.
function buildAuthErrorHint(
  status: number,
  url: string,
  toolName: string,
  { tokenType, hosted = false }: Pick<ApiAccess, "tokenType" | "hosted">,
): string {
  const isProjectsEndpoint = /\/projects(\?|$)/.test(url);
  const needs = (need: string, configure: string, cannot: string) =>
    hosted
      ? `${need}; ${cannot}.`
      : `${need}. Configure ${configure}; ${cannot}.`;
  const userToken = "userToken / ROLLBAR_USER_ACCESS_TOKEN";

  if (tokenType === "oauth") {
    if (hosted) {
      return status === 401
        ? "Rollbar refused the OAuth access token. Authorize this MCP client with Rollbar again."
        : "The Rollbar user doesn't have permission for this in the account chosen when authorizing, or the token lacks the scope it needs (read for reading, write for changes).";
    }
    return status === 401
      ? "Rollbar refused the OAuth access token. Log in to Rollbar again."
      : "The logged-in Rollbar user doesn't have permission for this in the account chosen at login, or the login lacks the scope it needs (read for reading, write for changes).";
  }

  if (status === 403 && isProjectsEndpoint) {
    return needs(
      "Project discovery requires an account or user token with read scope and access to the account",
      "accountToken / ROLLBAR_ACCOUNT_ACCESS_TOKEN or userToken / ROLLBAR_USER_ACCESS_TOKEN",
      "project tokens cannot list account projects",
    );
  }

  if (status === 401) {
    return hosted
      ? "Rollbar refused the access token."
      : "The Rollbar access token appears to be invalid or expired. Check ROLLBAR_ACCESS_TOKEN / ROLLBAR_ACCOUNT_ACCESS_TOKEN / ROLLBAR_USER_ACCESS_TOKEN (or the token in your .rollbar-mcp.json config).";
  }

  if (status === 403) {
    if (
      toolName === "get-agent-task-status" ||
      toolName === "list-agent-tasks"
    ) {
      return needs(
        "Reading agent tasks requires a personal account token with read scope, view access to the account and every project in the run, and AI features enabled for the account",
        userToken,
        "project and account-wide tokens cannot read agent tasks",
      );
    }
    if (toolName === "send-resolve-feedback") {
      return needs(
        "Sending Resolve feedback requires a personal account token with write scope, collab permission on every project in the run, and AI features enabled for the account",
        userToken,
        "project and account-wide tokens cannot send Resolve feedback",
      );
    }
    if (toolName === "start-rca" || toolName === "start-resolve") {
      return needs(
        "Starting agent tasks requires a user-scoped account token with write scope and collab permission on the task's projects",
        userToken,
        "project and account-wide tokens cannot start agent tasks",
      );
    }
    if (toolName === "post-item-comment") {
      return needs(
        "Posting requires a user-scoped account token with read and write scope and comment permission on the selected project",
        userToken,
        "project and account-wide tokens cannot post comments",
      );
    }
    if (toolName === "get-metrics") {
      return "The Metrics API requires the account's Advanced package, and a read-scope token that can read the selected projects.";
    }
    if (toolName === "update-item") {
      return "The token does not have sufficient privileges for this write operation. update-item requires a token (project or account) with write scope — read-only tokens will get a 403 here.";
    }
    return "The token does not have sufficient privileges for this request. Check its scope and the user's project permissions; requested features such as snooze history may also require account access.";
  }

  return "";
}

// Helper function for making Rollbar API requests
export async function makeRollbarRequest<T>(
  url: string,
  toolName: string,
  access: RequestAccess,
  options?: Omit<RequestInit, "headers"> & { headers?: Record<string, string> },
): Promise<T> {
  const response = await sendWithAccess(url, access, {
    ...options,
    headers: {
      "User-Agent": getUserAgent(toolName),
      Accept: "application/json",
      ...options?.headers,
    },
  });

  if (!response.ok) {
    const errorText = await response.text();
    let errorMessage = `Rollbar API error: ${response.status} ${response.statusText}`;

    // Try to parse error message from response
    try {
      const errorJson = JSON.parse(errorText) as { message?: string };
      if (errorJson.message) {
        // Keep the status available for callers deciding whether a failure is retryable.
        errorMessage = `Rollbar API error: ${errorJson.message} (HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ""})`;
      }
    } catch {
      // If not JSON, include the raw text if it's short
      if (errorText && errorText.length < 200) {
        errorMessage += ` - ${errorText}`;
      }
    }

    if (response.status === 401 || response.status === 403) {
      const hint = buildAuthErrorHint(response.status, url, toolName, access);
      if (hint) {
        errorMessage += ` (${hint})`;
      }
    }

    throw new Error(errorMessage);
  }

  return (await response.json()) as T;
}
