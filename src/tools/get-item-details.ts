import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/server";
import type { RollbarAuth } from "../auth.js";
import { makeRollbarRequest } from "../utils/api.js";
import { buildProjectParam } from "../utils/project-params.js";
import { injectProjectIdQueryParam } from "../utils/params.js";
import { getItemByCounter } from "../utils/item.js";
import {
  RollbarApiResponse,
  RollbarOccurrenceResponse,
} from "../types/index.js";
import { truncateOccurrence } from "../utils/truncation.js";

export function registerGetItemDetailsTool(
  server: McpServer,
  rollbarAuth: RollbarAuth,
) {
  return server.registerTool(
    "get-item-details",
    {
      description: "Get item details for a Rollbar item",
      inputSchema: z.object({
        counter: z.number().int().describe("Rollbar item counter"),
        max_tokens: z
          .number()
          .int()
          .optional()
          .default(20000)
          .describe(
            "Maximum tokens for occurrence data in response (default: 20000). Occurrence response will be truncated if it exceeds this limit.",
          ),
        project: buildProjectParam(rollbarAuth),
      }),
    },
    async ({ counter, max_tokens, project }) => {
      const auth = await rollbarAuth.resolveAuthContext(project);
      const { apiBase } = auth;
      const item = await getItemByCounter(counter, auth, "get-item-details");

      const occurrenceUrl = injectProjectIdQueryParam(
        `${apiBase}/instance/${item.last_occurrence_id}`,
        auth,
      );
      const occurrenceResponse = await makeRollbarRequest<
        RollbarApiResponse<RollbarOccurrenceResponse>
      >(occurrenceUrl, "get-item-details", auth);

      if (occurrenceResponse.err !== 0) {
        // We got the item but failed to get occurrence. Return just the item data.
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(item),
            },
          ],
        };
      }

      const occurrence = occurrenceResponse.result;

      // Remove the metadata section from occurrence.data
      if (occurrence.data && occurrence.data.metadata) {
        delete occurrence.data.metadata;
      }

      // Combine item and occurrence data
      const responseData = {
        ...item,
        occurrence: truncateOccurrence(occurrence, max_tokens),
      };

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(responseData),
          },
        ],
      };
    },
  );
}
