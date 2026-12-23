// What each tool needs from its caller's token: the OAuth scopes of every
// API route it calls, and whether it acts as the Rollbar user. A tool that
// looks up a project by name or id also calls GET /projects, which needs
// read, but a project token reaches its own project without that lookup.
// Rollbar's write scope doesn't include read.

import {
  requireScopes,
  type ScopeChallengeHandler,
} from "@modelcontextprotocol/server";

export type Scope = "read" | "write";

interface ToolNeeds {
  scopes: readonly [Scope, ...Scope[]];
  /** The scopes it needs with a project token, when that's fewer. */
  projectTokenScopes?: readonly Scope[];
  /**
   * Whether the tool acts as the Rollbar user, which needs a login or a
   * user-scoped token. A project token can't.
   */
  actsAsUser: boolean;
}

const TOOL_NEEDS = {
  "get-item-details": { scopes: ["read"], actsAsUser: false },
  "get-deployments": { scopes: ["read"], actsAsUser: false },
  "get-version": { scopes: ["read"], actsAsUser: false },
  "get-top-items": { scopes: ["read"], actsAsUser: false },
  "list-items": { scopes: ["read"], actsAsUser: false },
  // GET /projects. A project token's project is the one the host names, with
  // no request.
  "list-projects": {
    scopes: ["read"],
    projectTokenScopes: [],
    actsAsUser: false,
  },
  "list-occurrences": { scopes: ["read"], actsAsUser: false },
  "list-item-events": { scopes: ["read"], actsAsUser: false },
  // A POST, but the metrics routes take read.
  "get-metrics": { scopes: ["read"], actsAsUser: false },
  "get-replay": { scopes: ["read"], actsAsUser: false },
  "get-agent-task-status": { scopes: ["read"], actsAsUser: true },
  "list-agent-tasks": { scopes: ["read"], actsAsUser: true },
  // PATCH /item/:id, after GET /projects except with a project token.
  "update-item": {
    scopes: ["read", "write"],
    projectTokenScopes: ["write"],
    actsAsUser: false,
  },
  // POST /item/:id/comments, after GET /projects and, for a counter,
  // GET /item.
  "post-item-comment": { scopes: ["read", "write"], actsAsUser: true },
  // These send the project slug or run ID as is, with no lookup.
  "start-rca": { scopes: ["write"], actsAsUser: true },
  "start-resolve": { scopes: ["write"], actsAsUser: true },
  "send-resolve-feedback": { scopes: ["write"], actsAsUser: true },
} as const satisfies Record<string, ToolNeeds>;

export type ToolName = keyof typeof TOOL_NEEDS;

/** The scopes each tool needs. */
export const TOOL_SCOPES = Object.fromEntries(
  Object.entries(TOOL_NEEDS).map(([tool, needs]) => [tool, needs.scopes]),
) as { readonly [T in ToolName]: (typeof TOOL_NEEDS)[T]["scopes"] };

/** Whether `tool` acts as the Rollbar user. */
export function actsAsUser(tool: ToolName): boolean {
  return TOOL_NEEDS[tool].actsAsUser;
}

/** A hosted caller's scopes, and whether it can authorize again for more. */
export interface ScopePolicy {
  /**
   * The caller's scopes, when hosted. When unset, everything is registered
   * and nothing checks scopes.
   */
  scopes?: readonly string[];
  /**
   * Whether the caller can get more scopes by authorizing again, as an OAuth
   * client can. What needs more is then still listed, and using it gets a
   * 403 insufficient_scope challenge naming every scope it needs, so the
   * client can ask for them. Otherwise it's left out.
   */
  scopeChallenges?: boolean;
  /**
   * Whether the caller is a hosted project token. It reaches its own project
   * without looking it up, so some tools need fewer scopes (see
   * projectTokenScopes), and it has no user, so the tools that act as one
   * are left out, since they could only fail.
   */
  projectToken?: boolean;
}

/**
 * Whether to leave out a tool or resource that needs `needed`: the caller
 * lacks a scope, and can't authorize again to get it, as an API token can't.
 */
export function isLeftOut(
  needed: readonly Scope[],
  { scopes, scopeChallenges }: ScopePolicy,
): boolean {
  return (
    scopes !== undefined &&
    !scopeChallenges &&
    needed.some((scope) => !scopes.includes(scope))
  );
}

/** Whether to leave out `tool`: its caller can't use it. */
export function isToolLeftOut(tool: ToolName, policy: ScopePolicy): boolean {
  const needs: ToolNeeds = TOOL_NEEDS[tool];
  if (!policy.projectToken) {
    return isLeftOut(needs.scopes, policy);
  }
  return (
    needs.actsAsUser ||
    isLeftOut(needs.projectTokenScopes ?? needs.scopes, policy)
  );
}

/**
 * The scope challenge for a tool or resource that needs `needed`, when the
 * caller can authorize again for more scopes.
 */
export function scopeChallengeFor(
  needed: readonly [Scope, ...Scope[]],
  { scopes, scopeChallenges }: ScopePolicy,
): ScopeChallengeHandler | undefined {
  return scopes !== undefined && scopeChallenges
    ? requireScopes(...needed)
    : undefined;
}
