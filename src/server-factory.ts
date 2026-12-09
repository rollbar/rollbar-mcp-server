import { McpServer } from "@modelcontextprotocol/server";
import type { RollbarAuth } from "./auth.js";
import { registerAllResources } from "./resources/index.js";
import { registerAllTools, type ToolOptions } from "./tools/index.js";

/** An MCP server whose tools call the API with `rollbarAuth`'s tokens. */
export function createServer(
  rollbarAuth: RollbarAuth,
  options: ToolOptions = {},
): McpServer {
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
  registerAllResources(server, rollbarAuth, { hosted: options.hosted });
  registerAllTools(server, rollbarAuth, options);
  return server;
}
