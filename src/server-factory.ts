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
        // A server's tools and resources are fixed when it's built, so it
        // says they never change. A 2026-07-28 client then has nothing to
        // listen for, and a subscriptions/listen request is acknowledged and
        // closed at once, rather than held open with nothing to send.
        resources: { listChanged: false },
        tools: { listChanged: false },
      },
    },
  );
  registerAllResources(server, rollbarAuth, options);
  registerAllTools(server, rollbarAuth, options);
  return server;
}
