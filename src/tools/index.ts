import {
  requireScopes,
  type CallToolResult,
  type McpServer,
  type RegisteredTool,
} from "@modelcontextprotocol/server";
import type { RollbarAuth } from "../auth.js";
import { registerGetItemDetailsTool } from "./get-item-details.js";
import { registerGetDeploymentsTool } from "./get-deployments.js";
import { registerGetVersionTool } from "./get-version.js";
import { registerGetTopItemsTool } from "./get-top-items.js";
import { registerListItemsTool } from "./list-items.js";
import { registerUpdateItemTool } from "./update-item.js";
import { registerGetReplayTool } from "./get-replay.js";
import { registerListProjectsTool } from "./list-projects.js";
import { registerListOccurrencesTool } from "./list-occurrences.js";
import { registerListItemEventsTool } from "./list-item-events.js";
import { registerPostItemCommentTool } from "./post-item-comment.js";
import { registerGetMetricsTool } from "./get-metrics.js";
import { registerStartRcaTool } from "./start-rca.js";
import { registerStartResolveTool } from "./start-resolve.js";
import { registerGetAgentTaskStatusTool } from "./get-agent-task-status.js";
import { registerListAgentTasksTool } from "./list-agent-tasks.js";
import { registerSendResolveFeedbackTool } from "./send-resolve-feedback.js";
import {
  missingScopes,
  TOOL_SCOPES,
  type Scope,
  type ToolName,
} from "./scopes.js";

/** One tool call, for the host's log. */
export interface ToolCallEvent {
  tool: string;
  outcome: "ok" | "error";
  durationMs: number;
  /** The error's message, when the tool failed. */
  error?: string;
}

export interface ToolOptions {
  /**
   * The caller's scopes, when hosted. When unset, every tool is registered
   * and nothing checks scopes.
   */
  scopes?: readonly string[];
  /**
   * Whether the caller can get more scopes by authorizing again, as an OAuth
   * client can. A tool that needs more is then still listed, and calling it
   * gets a 403 insufficient_scope challenge naming every scope it needs, so
   * the client can ask for them. Otherwise the tool is left out.
   */
  scopeChallenges?: boolean;
  /**
   * Whether the caller can't act as a Rollbar user, as a hosted project
   * token can't. The tools that need one (USER_TOOLS) are then left out,
   * since they could only fail.
   */
  withoutUser?: boolean;
  /**
   * Never write to the server's disk or keep replays between requests:
   * get-replay only returns a resource link.
   */
  hosted?: boolean;
  /**
   * Called after each tool call. If it throws, the call's result is
   * unaffected.
   */
  onToolCall?: (event: ToolCallEvent) => void;
}

type Register = (
  server: McpServer,
  rollbarAuth: RollbarAuth,
  options: ToolOptions,
) => RegisteredTool;

// In the order tools/list lists them.
const TOOLS: Record<ToolName, Register> = {
  "get-item-details": registerGetItemDetailsTool,
  "get-deployments": registerGetDeploymentsTool,
  "get-version": registerGetVersionTool,
  "get-top-items": registerGetTopItemsTool,
  "list-items": registerListItemsTool,
  "update-item": registerUpdateItemTool,
  "get-replay": registerGetReplayTool,
  "list-projects": registerListProjectsTool,
  "list-occurrences": registerListOccurrencesTool,
  "list-item-events": registerListItemEventsTool,
  "post-item-comment": registerPostItemCommentTool,
  "get-metrics": registerGetMetricsTool,
  "start-rca": registerStartRcaTool,
  "start-resolve": registerStartResolveTool,
  "get-agent-task-status": registerGetAgentTaskStatusTool,
  "list-agent-tasks": registerListAgentTasksTool,
  "send-resolve-feedback": registerSendResolveFeedbackTool,
};

// The tools that act as the Rollbar user, which needs a login or a
// user-scoped token.
const USER_TOOLS: ReadonlySet<ToolName> = new Set<ToolName>([
  "post-item-comment",
  "start-rca",
  "start-resolve",
  "get-agent-task-status",
  "list-agent-tasks",
  "send-resolve-feedback",
]);

type Handler = (...args: unknown[]) => Promise<CallToolResult>;

function reportCalls(
  tool: string,
  handler: Handler,
  onToolCall: (event: ToolCallEvent) => void,
): Handler {
  const report = (event: ToolCallEvent) => {
    try {
      onToolCall(event);
    } catch {
      // The host's logging failing mustn't change the tool's result.
    }
  };
  return async (...args) => {
    const started = performance.now();
    const durationMs = () => Math.round(performance.now() - started);
    try {
      const result = await handler(...args);
      report({
        tool,
        outcome: result.isError ? "error" : "ok",
        durationMs: durationMs(),
      });
      return result;
    } catch (error) {
      report({
        tool,
        outcome: "error",
        durationMs: durationMs(),
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  };
}

export function registerAllTools(
  server: McpServer,
  rollbarAuth: RollbarAuth,
  options: ToolOptions = {},
) {
  const { scopes, scopeChallenges, withoutUser, onToolCall } = options;
  for (const [name, register] of Object.entries(TOOLS) as Array<
    [ToolName, Register]
  >) {
    if (scopes && !scopeChallenges && missingScopes(name, scopes).length > 0) {
      continue;
    }
    if (withoutUser && USER_TOOLS.has(name)) {
      continue;
    }
    const tool = register(server, rollbarAuth, options);
    if (scopes && scopeChallenges) {
      const needed: readonly [Scope, ...Scope[]] = TOOL_SCOPES[name];
      tool.update({ scopeChallenge: requireScopes(...needed) });
    }
    if (onToolCall) {
      tool.update({
        callback: reportCalls(name, tool.handler as Handler, onToolCall),
      });
    }
  }
}
