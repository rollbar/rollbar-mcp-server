import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/server";
import { resolveAuthContext } from "../config.js";
import { makeRollbarRequest } from "../utils/api.js";
import { buildProjectParam } from "../utils/project-params.js";
import { injectProjectIdQueryParam } from "../utils/params.js";
import { RollbarApiResponse, RollbarVersionsResponse } from "../types/index.js";

export function registerGetVersionTool(server: McpServer) {
  server.registerTool(
    "get-version",
    {
      description: "Get version details for a Rollbar project",
      inputSchema: z.object({
        version: z.coerce.string().describe("Version string (e.g. git sha)"),
        environment: z.coerce
          .string()
          .default("production")
          .describe("Environment name (default: production)"),
        project: buildProjectParam(),
      }),
    },
    async ({ version, environment, project }) => {
      const auth = await resolveAuthContext(project);
      const { token, apiBase } = auth;
      const versionsUrl = injectProjectIdQueryParam(
        `${apiBase}/versions/${version}?environment=${environment}`,
        auth,
      );
      const versionsResponse = await makeRollbarRequest<
        RollbarApiResponse<RollbarVersionsResponse>
      >(versionsUrl, "get-version", token);

      if (versionsResponse.err !== 0) {
        const errorMessage =
          versionsResponse.message ||
          `Unknown error (code: ${versionsResponse.err})`;
        throw new Error(`Rollbar API returned error: ${errorMessage}`);
      }

      const versionData = versionsResponse.result;

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(versionData),
          },
        ],
      };
    },
  );
}
