import { McpServer } from "@modelcontextprotocol/server";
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

export function registerAllTools(server: McpServer, rollbarAuth: RollbarAuth) {
  registerGetItemDetailsTool(server, rollbarAuth);
  registerGetDeploymentsTool(server, rollbarAuth);
  registerGetVersionTool(server, rollbarAuth);
  registerGetTopItemsTool(server, rollbarAuth);
  registerListItemsTool(server, rollbarAuth);
  registerUpdateItemTool(server, rollbarAuth);
  registerGetReplayTool(server, rollbarAuth);
  registerListProjectsTool(server, rollbarAuth);
  registerListOccurrencesTool(server, rollbarAuth);
  registerListItemEventsTool(server, rollbarAuth);
  registerPostItemCommentTool(server, rollbarAuth);
  registerGetMetricsTool(server, rollbarAuth);
  registerStartRcaTool(server, rollbarAuth);
  registerStartResolveTool(server, rollbarAuth);
  registerGetAgentTaskStatusTool(server, rollbarAuth);
  registerListAgentTasksTool(server, rollbarAuth);
  registerSendResolveFeedbackTool(server, rollbarAuth);
}
