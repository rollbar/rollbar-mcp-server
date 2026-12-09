// The OAuth scopes each tool needs: those of every API route it calls. A
// tool that looks up a project by name or id also calls GET /projects, which
// needs read. Rollbar's write scope doesn't include read.

export type Scope = "read" | "write";

export const TOOL_SCOPES = {
  "get-item-details": ["read"],
  "get-deployments": ["read"],
  "get-version": ["read"],
  "get-top-items": ["read"],
  "list-items": ["read"],
  "list-projects": ["read"],
  "list-occurrences": ["read"],
  "list-item-events": ["read"],
  // A POST, but the metrics routes take read.
  "get-metrics": ["read"],
  "get-replay": ["read"],
  "get-agent-task-status": ["read"],
  "list-agent-tasks": ["read"],
  // PATCH /item/:id, after GET /projects.
  "update-item": ["read", "write"],
  // POST /item/:id/comments, after GET /projects and, for a counter,
  // GET /item.
  "post-item-comment": ["read", "write"],
  // These send the project slug or run ID as is, with no lookup.
  "start-rca": ["write"],
  "start-resolve": ["write"],
  "send-resolve-feedback": ["write"],
} as const satisfies Record<string, readonly [Scope, ...Scope[]]>;

export type ToolName = keyof typeof TOOL_SCOPES;

/** The scopes in `TOOL_SCOPES[tool]` that `granted` lacks. */
export function missingScopes(
  tool: ToolName,
  granted: readonly string[],
): Scope[] {
  return TOOL_SCOPES[tool].filter((scope) => !granted.includes(scope));
}
