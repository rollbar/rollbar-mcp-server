import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import type { AuthInfo } from "@modelcontextprotocol/server";
import {
  createHostedHandler,
  type HostedOptions,
  TOOL_SCOPES,
} from "../../src/hosted.js";
import { __resetProjectsCacheForTests } from "../../src/utils/projects-cache.js";

// The hosted handler as moxapi will use it: each MCP request comes with the
// caller moxapi verified, and the tools' API requests go through the fetch
// moxapi passes in. Nothing else is substituted.

const mcpUrl = "https://api.rollbar.test/mcp";
const apiBase = "http://127.0.0.1:3000/api/1";
const allTools = Object.keys(TOOL_SCOPES).sort();
// The tools that act as the Rollbar user.
const userTools = [
  "get-agent-task-status",
  "list-agent-tasks",
  "post-item-comment",
  "send-resolve-feedback",
  "start-rca",
  "start-resolve",
];
const writeTools = [
  "post-item-comment",
  "send-resolve-feedback",
  "start-rca",
  "start-resolve",
  "update-item",
];

type ApiCall = {
  url: string;
  headers: Record<string, string>;
  request?: Request;
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function authInfo(
  token: string,
  tokenType: string,
  scopes: string[],
): AuthInfo {
  return {
    token,
    clientId: "test-client",
    scopes,
    resourceMetadataUrl:
      "https://api.rollbar.test/.well-known/oauth-protected-resource/mcp",
    extra: { tokenType },
  };
}

// Each era: a 2025-era client is served statelessly, a 2026-07-28 one with
// the per-request envelope.
const eras = [
  { era: "2025-11-25", versionNegotiation: undefined },
  {
    era: "2026-07-28",
    versionNegotiation: { mode: { pin: "2026-07-28" } },
  },
] as const;

describe.each(eras)(
  "hosted MCP handler, $era",
  ({ era, versionNegotiation }) => {
    let apiCalls: ApiCall[];
    let mcpVersions: Array<string | null>;
    let api: ReturnType<typeof vi.fn>;
    let responses: Response[];
    let client: Client | undefined;
    let onToolCall: ReturnType<typeof vi.fn>;

    beforeEach(() => {
      __resetProjectsCacheForTests();
      apiCalls = [];
      mcpVersions = [];
      responses = [];
      api = vi.fn();
      onToolCall = vi.fn();
      // The tools must never fall back to the global fetch.
      vi.stubGlobal(
        "fetch",
        vi.fn(() => {
          throw new Error("global fetch called");
        }),
      );
    });

    afterEach(async () => {
      await client?.close();
      client = undefined;
      vi.unstubAllGlobals();
      // Every request after the opening one used the era under test.
      expect(mcpVersions.at(-1)).toBe(era);
    });

    async function connect(
      caller: AuthInfo,
      options: Partial<HostedOptions> = {},
    ) {
      const handler = createHostedHandler({
        apiBase: `${apiBase}/`,
        fetch: async (url, init, request) => {
          apiCalls.push({
            url,
            headers: init?.headers as Record<string, string>,
            request,
          });
          return api(url, init);
        },
        onToolCall,
        ...options,
      });
      client = new Client(
        { name: "hosted-test", version: "1.0.0" },
        versionNegotiation ? { versionNegotiation } : {},
      );
      await client.connect(
        new StreamableHTTPClientTransport(new URL(mcpUrl), {
          requestInit: {
            headers: { "X-Real-IP": "203.0.113.9" },
          },
          fetch: async (url, init) => {
            const request = new Request(url, init);
            if (request.method === "POST") {
              mcpVersions.push(request.headers.get("MCP-Protocol-Version"));
            }
            const response = await handler.fetch(request, {
              authInfo: caller,
            });
            responses.push(response.clone());
            return response;
          },
        }),
      );
      return client;
    }

    const oneProject = () =>
      json({ err: 0, result: [{ id: 7, name: "backend", status: "enabled" }] });
    const version = () => json({ err: 0, result: { version: "abc123" } });

    describe("an OAuth caller", () => {
      it("lists every tool and calls the API with the caller's token as Bearer", async () => {
        api
          .mockResolvedValueOnce(oneProject())
          .mockResolvedValueOnce(version());
        const mcp = await connect(
          authInfo("jwt-1", "oauth", ["read", "write"]),
        );

        const { tools } = await mcp.listTools();
        expect(tools.map((tool) => tool.name).sort()).toEqual(allTools);

        const result = await mcp.callTool({
          name: "get-version",
          arguments: { version: "abc123" },
        });
        expect(result.isError).toBeFalsy();
        expect(apiCalls.map((call) => call.url)).toEqual([
          `${apiBase}/projects`,
          `${apiBase}/versions/abc123?environment=production&project_id=7`,
        ]);
        for (const call of apiCalls) {
          expect(call.headers.Authorization).toBe("Bearer jwt-1");
          expect(call.headers).not.toHaveProperty("X-Rollbar-Access-Token");
          // The host gets the MCP request, to copy its client address.
          expect(call.request?.headers.get("X-Real-IP")).toBe("203.0.113.9");
        }
      });

      it("answers a tool its token lacks a scope for with a 403 scope challenge, before the tool runs", async () => {
        const mcp = await connect(authInfo("jwt-1", "oauth", ["read"]));

        const { tools } = await mcp.listTools();
        expect(tools.map((tool) => tool.name).sort()).toEqual(allTools);

        await expect(
          mcp.callTool({
            name: "update-item",
            arguments: { itemId: 1, status: "resolved" },
          }),
        ).rejects.toThrow();
        const refused = responses.at(-1)!;
        expect(refused.status).toBe(403);
        const challenge = refused.headers.get("WWW-Authenticate") ?? "";
        expect(challenge).toMatch(/^Bearer /);
        expect(challenge).toContain('error="insufficient_scope"');
        expect(challenge).toContain('scope="read write"');
        expect(challenge).toContain(
          'resource_metadata="https://api.rollbar.test/.well-known/oauth-protected-resource/mcp"',
        );
        expect(api).not.toHaveBeenCalled();
        expect(onToolCall).not.toHaveBeenCalled();
      });

      it("answers a replay read its token lacks read for with a scope challenge", async () => {
        const mcp = await connect(authInfo("jwt-1", "oauth", ["write"]));

        const { resourceTemplates } = await mcp.listResourceTemplates();
        expect(resourceTemplates).toHaveLength(2);

        await expect(
          mcp.readResource({ uri: "rollbar://replay/production/s1/r1" }),
        ).rejects.toThrow();
        const refused = responses.at(-1)!;
        expect(refused.status).toBe(403);
        const challenge = refused.headers.get("WWW-Authenticate") ?? "";
        expect(challenge).toContain('error="insufficient_scope"');
        expect(challenge).toContain('scope="read"');
        expect(api).not.toHaveBeenCalled();
      });
    });

    describe("an API token caller", () => {
      it("leaves out the tools its scopes don't allow", async () => {
        const mcp = await connect(authInfo("acct-token", "account", ["read"]));

        const { tools } = await mcp.listTools();

        expect(tools.map((tool) => tool.name).sort()).toEqual(
          allTools.filter((name) => !writeTools.includes(name)),
        );
      });

      it("leaves out the replay resource without read, as it does get-replay", async () => {
        const writeOnly = await connect(
          authInfo("acct-token", "account", ["write"]),
        );
        expect(
          (await writeOnly.listResourceTemplates()).resourceTemplates,
        ).toEqual([]);
        await client?.close();

        const reader = await connect(authInfo("acct-token", "account", ["read"]));
        expect(
          (await reader.listResourceTemplates()).resourceTemplates,
        ).toHaveLength(2);
      });

      it("lists a project token's project by the name the host gives, without the host's API address", async () => {
        api.mockResolvedValueOnce(version());
        const caller = authInfo("proj-token", "project", ["read"]);
        const mcp = await connect({
          ...caller,
          extra: { tokenType: "project", projectName: "Backend" },
        });

        const listed = await mcp.callTool({
          name: "list-projects",
          arguments: {},
        });
        const [content] = listed.content as Array<{ text: string }>;
        expect(JSON.parse(content.text)).toEqual([{ name: "Backend" }]);

        const result = await mcp.callTool({
          name: "get-version",
          arguments: { version: "abc123", project: "Backend" },
        });
        expect(result.isError).toBeFalsy();
        expect(apiCalls.map((call) => call.url)).toEqual([
          `${apiBase}/versions/abc123?environment=production`,
        ]);
      });

      it("calls a project token's project \"default\" when the host gives no name", async () => {
        const mcp = await connect(authInfo("proj-token", "project", ["read"]));

        const listed = await mcp.callTool({
          name: "list-projects",
          arguments: {},
        });
        const [content] = listed.content as Array<{ text: string }>;
        expect(JSON.parse(content.text)).toEqual([{ name: "default" }]);
      });

      it("leaves out the tools that act as a user, for a project token", async () => {
        const mcp = await connect(
          authInfo("proj-token", "project", ["read", "write"]),
        );

        const { tools } = await mcp.listTools();

        expect(tools.map((tool) => tool.name).sort()).toEqual(
          allTools.filter((name) => !userTools.includes(name)),
        );
      });

      it("lets a write-only project token update an item, with no project lookup", async () => {
        api.mockResolvedValueOnce(json({ err: 0, result: {} }));
        const mcp = await connect(authInfo("proj-token", "project", ["write"]));

        const { tools } = await mcp.listTools();
        expect(tools.map((tool) => tool.name).sort()).toEqual([
          "list-projects",
          "update-item",
        ]);

        const result = await mcp.callTool({
          name: "update-item",
          arguments: { itemId: 42, status: "resolved" },
        });
        expect(result.isError).toBeFalsy();
        expect(apiCalls.map((call) => call.url)).toEqual([
          `${apiBase}/item/42`,
        ]);
        expect(api.mock.calls[0][1]).toMatchObject({ method: "PATCH" });
        expect(apiCalls[0].headers["X-Rollbar-Access-Token"]).toBe(
          "proj-token",
        );
      });

      it("links a project token's replay when the project is left blank", async () => {
        api.mockResolvedValueOnce(json({ err: 0, result: { events: [] } }));
        const mcp = await connect(authInfo("proj-token", "project", ["read"]));

        const result = await mcp.callTool({
          name: "get-replay",
          arguments: {
            environment: "production",
            sessionId: "s1",
            replayId: "r1",
            project: "",
          },
        });

        expect(result.isError).toBeFalsy();
        expect(result.content).toContainEqual(
          expect.objectContaining({ uri: "rollbar://replay/production/s1/r1" }),
        );
        expect(apiCalls.map((call) => call.url)).toEqual([
          `${apiBase}/environment/production/session/s1/replay/r1`,
        ]);
      });

      it("tells the caller what its token needs, without local setup advice", async () => {
        api.mockResolvedValueOnce(json({ err: 1, message: "Forbidden" }, 403));
        const mcp = await connect(authInfo("acct-token", "account", ["read"]));

        const result = await mcp.callTool({
          name: "get-agent-task-status",
          arguments: { task_session_id: "run-1" },
        });

        expect(result.isError).toBe(true);
        const [content] = result.content as Array<{ text: string }>;
        expect(content.text).toContain(
          "Reading agent tasks requires a personal account token",
        );
        expect(content.text).not.toMatch(/Configure|ROLLBAR_|rollbar-mcp/);
      });

      it("sends an account token in X-Rollbar-Access-Token", async () => {
        api
          .mockResolvedValueOnce(oneProject())
          .mockResolvedValueOnce(version());
        const mcp = await connect(authInfo("acct-token", "account", ["read"]));

        await mcp.callTool({
          name: "get-version",
          arguments: { version: "abc123" },
        });

        expect(apiCalls).toHaveLength(2);
        for (const call of apiCalls) {
          expect(call.headers["X-Rollbar-Access-Token"]).toBe("acct-token");
          expect(call.headers).not.toHaveProperty("Authorization");
        }
      });

      it("lets the API decide whether an account token acts as a user", async () => {
        api.mockResolvedValueOnce(
          json({
            err: 0,
            result: {
              task_session_id: "run-1",
              agent_type: "rca",
              status: "queued",
            },
          }),
        );
        const mcp = await connect(authInfo("acct-token", "account", ["read"]));

        const result = await mcp.callTool({
          name: "get-agent-task-status",
          arguments: { task_session_id: "run-1" },
        });

        expect(result.isError).toBeFalsy();
        expect(apiCalls.map((call) => call.url)).toEqual([
          `${apiBase}/agent_tasks/run-1`,
        ]);
        expect(apiCalls[0].headers["X-Rollbar-Access-Token"]).toBe(
          "acct-token",
        );
      });

      it("uses a project token for its own project, with no project lookup", async () => {
        api.mockResolvedValueOnce(version());
        const mcp = await connect(authInfo("proj-token", "project", ["read"]));

        const result = await mcp.callTool({
          name: "get-version",
          arguments: { version: "abc123" },
        });

        expect(result.isError).toBeFalsy();
        expect(apiCalls.map((call) => call.url)).toEqual([
          `${apiBase}/versions/abc123?environment=production`,
        ]);
        expect(apiCalls[0].headers["X-Rollbar-Access-Token"]).toBe(
          "proj-token",
        );
      });
    });

    it("serves each request with its own caller's token", async () => {
      api.mockImplementation(async () => oneProject());
      const first = await connect(authInfo("jwt-a", "oauth", ["read"]));
      await first.callTool({ name: "list-projects", arguments: {} });
      await first.close();
      const second = await connect(authInfo("acct-b", "account", ["read"]));
      await second.callTool({ name: "list-projects", arguments: {} });

      expect(apiCalls.map((call) => call.headers)).toEqual([
        expect.objectContaining({ Authorization: "Bearer jwt-a" }),
        expect.objectContaining({ "X-Rollbar-Access-Token": "acct-b" }),
      ]);
    });

    it("never writes a replay to disk, and fetches it again for every read", async () => {
      // The projects are cached across requests, so route by URL.
      api.mockImplementation(async (url: string) =>
        url.endsWith("/projects")
          ? oneProject()
          : json({ err: 0, result: { events: [] } }),
      );
      const mcp = await connect(authInfo("jwt-1", "oauth", ["read"]));

      const { tools } = await mcp.listTools();
      const getReplay = tools.find((tool) => tool.name === "get-replay");
      const delivery = (
        getReplay?.inputSchema.properties as Record<string, { enum?: string[] }>
      ).delivery;
      expect(delivery.enum).toEqual(["resource"]);

      const result = await mcp.callTool({
        name: "get-replay",
        arguments: {
          environment: "production",
          sessionId: "s1",
          replayId: "r1",
        },
      });
      expect(result.isError).toBeFalsy();
      const link = result.content.find(
        (entry) => entry.type === "resource_link",
      );
      expect(link).toMatchObject({ uri: "rollbar://replay/production/s1/r1" });

      await mcp.readResource({ uri: "rollbar://replay/production/s1/r1" });
      expect(
        apiCalls.filter((call) => call.url.includes("/replay/")),
      ).toHaveLength(2);
    });

    it("serves a replay to a caller with several projects, through a link that names the project", async () => {
      const twoProjects = () =>
        json({
          err: 0,
          result: [
            { id: 7, name: "backend", status: "enabled" },
            { id: 8, name: "web app", status: "enabled" },
          ],
        });
      api.mockImplementation(async (url: string) =>
        url.endsWith("/projects")
          ? twoProjects()
          : json({ err: 0, result: { events: [] } }),
      );
      const mcp = await connect(authInfo("jwt-1", "oauth", ["read"]));

      const result = await mcp.callTool({
        name: "get-replay",
        arguments: {
          environment: "production",
          sessionId: "s1",
          replayId: "r1",
          project: "web app",
        },
      });
      expect(result.isError).toBeFalsy();
      const link = result.content.find(
        (entry) => entry.type === "resource_link",
      );
      const uri = "rollbar://replay/web%20app/production/s1/r1";
      expect(link).toMatchObject({ uri });

      const read = await mcp.readResource({ uri });
      expect(read.contents[0]).toMatchObject({
        uri,
        text: JSON.stringify({ events: [] }),
      });
      expect(
        apiCalls
          .filter((call) => call.url.includes("/replay/"))
          .map((call) => call.url),
      ).toEqual([
        `${apiBase}/environment/production/session/s1/replay/r1?project_id=8`,
        `${apiBase}/environment/production/session/s1/replay/r1?project_id=8`,
      ]);
    });

    it("reports each tool call to the host", async () => {
      api.mockResolvedValueOnce(json({ err: 1, message: "Nope" }, 403));
      const caller = authInfo("proj-token", "project", ["read"]);
      const mcp = await connect(caller);

      await mcp.callTool({
        name: "get-version",
        arguments: { version: "abc123" },
      });

      expect(onToolCall).toHaveBeenCalledTimes(1);
      expect(onToolCall).toHaveBeenCalledWith({
        tool: "get-version",
        outcome: "error",
        durationMs: expect.any(Number),
        error: expect.stringContaining("Rollbar API error: Nope (HTTP 403"),
        // Everything but the token, so the event can be logged as it is.
        authInfo: {
          clientId: caller.clientId,
          scopes: caller.scopes,
          resourceMetadataUrl: caller.resourceMetadataUrl,
          extra: caller.extra,
        },
      });
      expect(onToolCall.mock.calls[0][0].authInfo).not.toHaveProperty("token");
    });

    it("says its tool and resource lists never change", async () => {
      const mcp = await connect(authInfo("jwt-1", "oauth", ["read"]));
      await mcp.listTools();

      expect(mcp.getServerCapabilities()).toMatchObject({
        tools: { listChanged: false },
        resources: { listChanged: false },
      });
    });

    // A listen stream with something to listen for stays open, with only
    // keep-alives to send: nothing announces a change.
    it.runIf(era === "2026-07-28")(
      "acknowledges a listen request and closes it at once",
      async () => {
        const mcp = await connect(authInfo("jwt-1", "oauth", ["read"]));

        const subscription = await mcp.listen({
          toolsListChanged: true,
          resourcesListChanged: true,
        });

        expect(subscription.honoredFilter).toEqual({});
        await expect(subscription.closed).resolves.toBe("graceful");
        // The stream ends after two events: the acknowledgement, naming
        // nothing, and the listen request's result, which ends it.
        const stream = responses.at(-1)!;
        expect(stream.headers.get("Content-Type")).toBe("text/event-stream");
        const events = (await stream.text())
          .split("\n")
          .filter((line) => line.startsWith("data: "))
          .map((line) => JSON.parse(line.slice("data: ".length)));
        expect(events).toEqual([
          expect.objectContaining({
            method: "notifications/subscriptions/acknowledged",
            params: expect.objectContaining({ notifications: {} }),
          }),
          expect.objectContaining({
            result: expect.objectContaining({ resultType: "complete" }),
          }),
        ]);
      },
    );
  },
);
