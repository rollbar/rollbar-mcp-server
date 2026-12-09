import "./load-env.js";
import "./utils/proxy.js";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { createLocalAuth, loadLocalCredentials } from "./local-auth.js";
import { createServer } from "./server-factory.js";

async function main() {
  const server = createServer(
    await createLocalAuth(await loadLocalCredentials()),
  );
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("Rollbar MCP Server running on stdio");
}

main().catch((error) => {
  console.error("Fatal error in main():", error);
  process.exit(1);
});
