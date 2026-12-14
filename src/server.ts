import "./load-env.js";
import "./utils/proxy.js";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { createLocalAuth, loadLocalCredentials } from "./local-auth.js";
import { createServer } from "./server-factory.js";

async function main() {
  const local = await loadLocalCredentials();
  // A server per connection, so both protocol eras are served: a 2026-07-28
  // client and a 2025-era one each get their own.
  serveStdio(async () => createServer(await createLocalAuth(local)), {
    onerror: (error) => console.error("MCP stdio error:", error),
  });
  console.error("Rollbar MCP Server running on stdio");
}

main().catch((error) => {
  console.error("Fatal error in main():", error);
  process.exit(1);
});
