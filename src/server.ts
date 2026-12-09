import "./load-env.js";
import "./utils/proxy.js";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { RollbarAuth } from "./auth.js";
import { loadConfig } from "./config.js";
import { createServer } from "./server-factory.js";

const server = createServer(new RollbarAuth(loadConfig()));

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("Rollbar MCP Server running on stdio");
}

main().catch((error) => {
  console.error("Fatal error in main():", error);
  process.exit(1);
});
