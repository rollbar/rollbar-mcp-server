import { describe, expect, it, vi } from "vitest";
import { McpServer } from "@modelcontextprotocol/server";
import { RollbarAuth } from "../../../src/auth.js";
import { registerAllTools } from "../../../src/tools/index.js";
import { missingScopes, TOOL_SCOPES } from "../../../src/tools/scopes.js";

const rollbarAuth = new RollbarAuth({
  projects: [],
  accountToken: "acct",
  apiBase: "https://api.rollbar.com/api/1",
});

function registered(options: Parameters<typeof registerAllTools>[2] = {}) {
  const server = new McpServer({ name: "test", version: "1.0.0" });
  const spy = vi.spyOn(server, "registerTool");
  registerAllTools(server, rollbarAuth, options);
  return spy.mock.calls.map(([name]) => name);
}

describe("tool scopes", () => {
  it("has an entry for exactly the tools there are", () => {
    expect(registered().sort()).toEqual(Object.keys(TOOL_SCOPES).sort());
  });

  it("names the scopes a caller lacks", () => {
    expect(missingScopes("update-item", ["read"])).toEqual(["write"]);
    expect(missingScopes("start-rca", ["read"])).toEqual(["write"]);
    expect(missingScopes("get-version", ["write"])).toEqual(["read"]);
    expect(missingScopes("post-item-comment", ["read", "write"])).toEqual([]);
  });

  it("leaves out the tools a caller can't use when it can't get more scopes", () => {
    expect(registered({ scopes: ["write"] }).sort()).toEqual([
      "send-resolve-feedback",
      "start-rca",
      "start-resolve",
    ]);
    expect(registered({ scopes: [] })).toEqual([]);
  });

  it("keeps every tool when the caller can get more scopes", () => {
    expect(
      registered({ scopes: ["read"], scopeChallenges: true }).sort(),
    ).toEqual(Object.keys(TOOL_SCOPES).sort());
  });

  it("registers every tool, with no scope checks, when not hosted", () => {
    expect(registered()).toHaveLength(Object.keys(TOOL_SCOPES).length);
  });
});
