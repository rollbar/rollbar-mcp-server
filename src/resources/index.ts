import type { McpServer } from "@modelcontextprotocol/server";
import type { RollbarAuth } from "../auth.js";
import {
  isLeftOut,
  scopeChallengeFor,
  TOOL_SCOPES,
  type ScopePolicy,
} from "../tools/scopes.js";
import { registerReplayResource } from "./replay-resource.js";

/**
 * Registers the resources. A caller's scopes gate them as they gate the
 * tools: the replay resource calls the same API route as get-replay.
 */
export function registerAllResources(
  server: McpServer,
  rollbarAuth: RollbarAuth,
  options: ScopePolicy & { hosted?: boolean } = {},
) {
  const replayScopes = TOOL_SCOPES["get-replay"];
  if (isLeftOut(replayScopes, options)) {
    return;
  }
  registerReplayResource(server, rollbarAuth, {
    cache: !options.hosted,
    scopeChallenge: scopeChallengeFor(replayScopes, options),
  });
}

export {
  buildReplayResourceUri,
  cacheReplayData,
  fetchReplayData,
} from "./replay-resource.js";
