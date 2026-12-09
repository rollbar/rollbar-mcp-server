import type { ApiAccess } from "../auth.js";
import { getUserAgent } from "../config.js";

type RequestAccess = Pick<ApiAccess, "token" | "tokenType" | "renew" | "fetch">;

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
  const send = (token: string) =>
    fetchFn(url, {
      ...init,
      headers: {
        ...init.headers,
        ...authHeaders({ token, tokenType: access.tokenType }),
      },
    });
  const response = await send(access.token);
  if (response.status !== 401 || !access.renew) {
    return response;
  }
  const renewed = await access.renew(access.token);
  if (renewed === access.token) {
    return response;
  }
  await response.body?.cancel();
  return send(renewed);
}

// Builds a short, actionable hint appended to 401/403 error messages,
// naming the most likely cause instead of leaving the caller with a bare
// "Unauthorized"/"Forbidden". This is best-effort guidance based on the
// endpoint and tool involved — it never changes the underlying error.
function buildAuthErrorHint(
  status: number,
  url: string,
  toolName: string,
  tokenType: ApiAccess["tokenType"],
): string {
  const isProjectsEndpoint = /\/projects(\?|$)/.test(url);

  if (tokenType === "oauth") {
    return status === 401
      ? "Rollbar refused the OAuth access token. Log in to Rollbar again."
      : "The logged-in Rollbar user doesn't have permission for this in the account chosen at login, or the login lacks the scope it needs (read for reading, write for changes).";
  }

  if (status === 403 && isProjectsEndpoint) {
    return "Project discovery requires an account or user token with read scope and access to the account. Configure accountToken / ROLLBAR_ACCOUNT_ACCESS_TOKEN or userToken / ROLLBAR_USER_ACCESS_TOKEN; project tokens cannot list account projects.";
  }

  if (status === 401) {
    return "The Rollbar access token appears to be invalid or expired. Check ROLLBAR_ACCESS_TOKEN / ROLLBAR_ACCOUNT_ACCESS_TOKEN / ROLLBAR_USER_ACCESS_TOKEN (or the token in your .rollbar-mcp.json config).";
  }

  if (status === 403) {
    if (
      toolName === "get-agent-task-status" ||
      toolName === "list-agent-tasks"
    ) {
      return "Reading agent tasks requires a personal account token with read scope, view access to the account and every project in the run, and AI features enabled for the account. Configure userToken / ROLLBAR_USER_ACCESS_TOKEN; project and account-wide tokens cannot read agent tasks.";
    }
    if (toolName === "send-resolve-feedback") {
      return "Sending Resolve feedback requires a personal account token with write scope, collab permission on every project in the run, and AI features enabled for the account. Configure userToken / ROLLBAR_USER_ACCESS_TOKEN; project and account-wide tokens cannot send Resolve feedback.";
    }
    if (toolName === "start-rca" || toolName === "start-resolve") {
      return "Starting agent tasks requires a user-scoped account token with write scope and collab permission on the task's projects. Configure userToken / ROLLBAR_USER_ACCESS_TOKEN; project and account-wide tokens cannot start agent tasks.";
    }
    if (toolName === "post-item-comment") {
      return "Posting requires a user-scoped account token with read and write scope and comment permission on the selected project. Configure userToken / ROLLBAR_USER_ACCESS_TOKEN; project and account-wide tokens cannot post comments.";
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
      const hint = buildAuthErrorHint(
        response.status,
        url,
        toolName,
        access.tokenType,
      );
      if (hint) {
        errorMessage += ` (${hint})`;
      }
    }

    throw new Error(errorMessage);
  }

  return (await response.json()) as T;
}
