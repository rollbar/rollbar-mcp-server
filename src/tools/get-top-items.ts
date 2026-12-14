import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/server";
import type { RollbarAuth } from "../auth.js";
import { makeRollbarRequest } from "../utils/api.js";
import { buildProjectParam } from "../utils/project-params.js";
import { injectProjectIdQueryParam } from "../utils/params.js";
import { RollbarApiResponse, RollbarTopItemResponse } from "../types/index.js";

export function registerGetTopItemsTool(
  server: McpServer,
  rollbarAuth: RollbarAuth,
) {
  return server.registerTool(
    "get-top-items",
    {
      description: "Get list of top items in the Rollbar project",
      inputSchema: z.object({
        environment: z.coerce
          .string()
          .default("production")
          .describe("Environment name (default: production)"),
        project: buildProjectParam(rollbarAuth),
      }),
    },
    async ({ environment, project }) => {
      const auth = await rollbarAuth.resolveAuthContext(project);
      const { apiBase } = auth;
      // Encoded, so the environment stays one query value, whatever it contains
      const query = new URLSearchParams({
        hours: "24",
        environments: environment,
        sort: "occurrences",
      });
      const reportUrl = injectProjectIdQueryParam(
        `${apiBase}/reports/top_active_items?${query}`,
        auth,
      );
      const reportResponse = await makeRollbarRequest<
        RollbarApiResponse<RollbarTopItemResponse>
      >(reportUrl, "get-top-items", auth);

      if (reportResponse.err !== 0) {
        const errorMessage =
          reportResponse.message ||
          `Unknown error (code: ${reportResponse.err})`;
        throw new Error(`Rollbar API returned error: ${errorMessage}`);
      }

      const topItems = reportResponse.result;

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(topItems),
          },
        ],
      };
    },
  );
}
