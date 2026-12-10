import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/server";
import type { RollbarAuth } from "../auth.js";
import { makeRollbarRequest } from "../utils/api.js";
import { buildProjectParam } from "../utils/project-params.js";
import { injectProjectIdQueryParam } from "../utils/params.js";
import { RollbarApiResponse, RollbarVersionsResponse } from "../types/index.js";

export function registerGetVersionTool(
  server: McpServer,
  rollbarAuth: RollbarAuth,
) {
  return server.registerTool(
    "get-version",
    {
      description: "Get version details for a Rollbar project",
      inputSchema: z.object({
        version: z.coerce
          .string()
          // Encoded, it's one path segment, but "." and ".." would still be
          // read as a step in the path, not as a version.
          .refine(
            (version) => version !== "" && version !== "." && version !== "..",
            "Version must name a version",
          )
          .describe("Version string (e.g. git sha)"),
        environment: z.coerce
          .string()
          .default("production")
          .describe("Environment name (default: production)"),
        project: buildProjectParam(rollbarAuth),
      }),
    },
    async ({ version, environment, project }) => {
      const auth = await rollbarAuth.resolveAuthContext(project);
      const { apiBase } = auth;
      // Encoded, so the version stays one path segment and the environment
      // one query value, whatever they contain
      const query = new URLSearchParams({ environment });
      const versionsUrl = injectProjectIdQueryParam(
        `${apiBase}/versions/${encodeURIComponent(version)}?${query}`,
        auth,
      );
      const versionsResponse = await makeRollbarRequest<
        RollbarApiResponse<RollbarVersionsResponse>
      >(versionsUrl, "get-version", auth);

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
