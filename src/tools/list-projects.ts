import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";
import type { RollbarAuth } from "../auth.js";
import type { ToolOptions } from "./index.js";
import { getProjects } from "../utils/projects-cache.js";

export function registerListProjectsTool(
  server: McpServer,
  rollbarAuth: RollbarAuth,
  { hosted = false }: ToolOptions = {},
) {
  return server.registerTool(
    "list-projects",
    {
      description:
        "List configured Rollbar projects available to this MCP server",
      inputSchema: z.object({}),
    },
    async () => {
      const accountMode = await rollbarAuth.getAccountModeInfo();

      if (accountMode.active && accountMode.access) {
        const projects = await getProjects(accountMode.access);
        const result = projects.map((p) => ({
          id: p.id,
          name: p.name,
          status: p.status,
        }));
        return {
          content: [{ type: "text", text: JSON.stringify(result) }],
        };
      }

      // A hosted server's API base is the host's own address, so it isn't
      // shown.
      const projects = rollbarAuth.projects.map((p) =>
        hosted ? { name: p.name } : { name: p.name, apiBase: p.apiBase },
      );
      return {
        content: [{ type: "text", text: JSON.stringify(projects) }],
      };
    },
  );
}
