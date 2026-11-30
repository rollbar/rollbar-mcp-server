#!/usr/bin/env node

// `login`, `logout` and `status` run as terminal commands; anything else
// starts the MCP server. The server is imported only when it's needed: its
// config module exits when no token is configured, which is exactly when
// someone runs `login`.

import "./load-env.js";
import "./utils/proxy.js";
import { isOAuthCommand, runOAuthCommand } from "./oauth/commands.js";

const command = process.argv[2];

if (isOAuthCommand(command)) {
  process.exitCode = await runOAuthCommand(command, process.argv.slice(3));
} else {
  await import("./server.js");
}
