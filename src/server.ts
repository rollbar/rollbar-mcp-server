import "./load-env.js";
import "./utils/proxy.js";
import { McpServer } from "@modelcontextprotocol/server";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { registerAllTools } from "./tools/index.js";
import { registerAllResources } from "./resources/index.js";

// Create server instance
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

// Register all tools
registerAllResources(server);
registerAllTools(server);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("Rollbar MCP Server running on stdio");
}

main().catch((error) => {
  console.error("Fatal error in main():", error);
  process.exit(1);
});
