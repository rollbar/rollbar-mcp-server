import { McpServer } from "@modelcontextprotocol/server";
import type { RollbarAuth } from "./auth.js";
import { registerAllResources } from "./resources/index.js";
import { registerAllTools } from "./tools/index.js";

/** An MCP server whose tools call the API with `rollbarAuth`'s tokens. */
export function createServer(rollbarAuth: RollbarAuth): McpServer {
  const server = new McpServer(
    {
      name: "rollbar",
      version: "0.0.1",
    },
    {
      capabilities: {
        resources: {},
        tools: {},
      },
    },
  );
  registerAllResources(server, rollbarAuth);
  registerAllTools(server, rollbarAuth);
  return server;
}
