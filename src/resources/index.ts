import type { McpServer } from "@modelcontextprotocol/server";
import { registerReplayResource } from "./replay-resource.js";

export function registerAllResources(server: McpServer) {
  registerReplayResource(server);
}

export {
  buildReplayResourceUri,
  cacheReplayData,
  fetchReplayData,
} from "./replay-resource.js";
