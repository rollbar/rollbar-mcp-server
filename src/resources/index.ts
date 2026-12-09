import type { McpServer } from "@modelcontextprotocol/server";
import type { RollbarAuth } from "../auth.js";
import { registerReplayResource } from "./replay-resource.js";

export function registerAllResources(
  server: McpServer,
  rollbarAuth: RollbarAuth,
) {
  registerReplayResource(server, rollbarAuth);
}

export {
  buildReplayResourceUri,
  cacheReplayData,
  fetchReplayData,
} from "./replay-resource.js";
