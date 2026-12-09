import type { ApiAccess } from "../auth.js";
import { getUserAgent } from "../config.js";

/** The header that carries a token to the API. */
export function authHeaders(
  access: Pick<ApiAccess, "token" | "tokenType">,
): Record<string, string> {
  return { "X-Rollbar-Access-Token": access.token };
}

// Builds a short, actionable hint appended to 401/403 error messages,
// naming the most likely cause instead of leaving the caller with a bare
// "Unauthorized"/"Forbidden". This is best-effort guidance based on the
// endpoint and tool involved — it never changes the underlying error.
function buildAuthErrorHint(
  status: number,
  url: string,
  toolName: string,
): string {
  const isProjectsEndpoint = /\/projects(\?|$)/.test(url);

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
  access: Pick<ApiAccess, "token" | "tokenType">,
  options?: RequestInit,
): Promise<T> {
  const headers = {
    "User-Agent": getUserAgent(toolName),
    ...authHeaders(access),
    Accept: "application/json",
    ...options?.headers,
  };

  const response = await fetch(url, {
    ...options,
    headers,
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
      const hint = buildAuthErrorHint(response.status, url, toolName);
      if (hint) {
        errorMessage += ` (${hint})`;
      }
    }

    throw new Error(errorMessage);
  }

  return (await response.json()) as T;
}
