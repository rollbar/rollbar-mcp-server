import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/server";
import type { RollbarAuth } from "../auth.js";
import { makeRollbarRequest } from "../utils/api.js";
import { buildProjectParam } from "../utils/project-params.js";
import { injectProjectIdQueryParam } from "../utils/params.js";
import { RollbarApiResponse, RollbarDeployResponse } from "../types/index.js";

export function registerGetDeploymentsTool(
  server: McpServer,
  rollbarAuth: RollbarAuth,
) {
  return server.registerTool(
    "get-deployments",
    {
      description: "Get deployments data from Rollbar",
      inputSchema: z.object({
        limit: z
          .number()
          .int()
          .describe("Number of Rollbar deployments to retrieve"),
        project: buildProjectParam(rollbarAuth),
      }),
    },
    async ({ limit, project }) => {
      const auth = await rollbarAuth.resolveAuthContext(project);
      const { apiBase } = auth;
      const deploysUrl = injectProjectIdQueryParam(
        `${apiBase}/deploys?limit=${limit}`,
        auth,
      );
      const deploysResponse = await makeRollbarRequest<
        RollbarApiResponse<RollbarDeployResponse>
      >(deploysUrl, "get-deployments", auth);

      if (deploysResponse.err !== 0) {
        const errorMessage =
          deploysResponse.message ||
          `Unknown error (code: ${deploysResponse.err})`;
        throw new Error(`Rollbar API returned error: ${errorMessage}`);
      }

      const deployments = deploysResponse.result;

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(deployments),
          },
        ],
      };
    },
  );
}
