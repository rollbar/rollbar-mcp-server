import { describe, expect, it, vi } from "vitest";
import { McpServer } from "@modelcontextprotocol/server";
import { RollbarAuth } from "../../../src/auth.js";
import { registerAllTools } from "../../../src/tools/index.js";
import {
  actsAsUser,
  isLeftOut,
  scopeChallengeFor,
  TOOL_SCOPES,
  type ToolName,
} from "../../../src/tools/scopes.js";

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

  it("leaves out what an API token lacks a scope for", () => {
    expect(isLeftOut(TOOL_SCOPES["update-item"], { scopes: ["read"] })).toBe(
      true,
    );
    expect(isLeftOut(TOOL_SCOPES["start-rca"], { scopes: ["read"] })).toBe(
      true,
    );
    expect(isLeftOut(TOOL_SCOPES["get-version"], { scopes: ["write"] })).toBe(
      true,
    );
    expect(
      isLeftOut(TOOL_SCOPES["post-item-comment"], {
        scopes: ["read", "write"],
      }),
    ).toBe(false);
  });

  it("challenges instead of leaving out, for a caller that can get more scopes", () => {
    const oauth = { scopes: ["read"], scopeChallenges: true };
    expect(isLeftOut(TOOL_SCOPES["update-item"], oauth)).toBe(false);
    expect(scopeChallengeFor(TOOL_SCOPES["update-item"], oauth)).toEqual(
      expect.any(Function),
    );
    expect(
      scopeChallengeFor(TOOL_SCOPES["update-item"], { scopes: ["read"] }),
    ).toBeUndefined();
    expect(scopeChallengeFor(TOOL_SCOPES["update-item"], {})).toBeUndefined();
  });

  it("checks nothing when not hosted", () => {
    expect(isLeftOut(TOOL_SCOPES["update-item"], {})).toBe(false);
  });

  it("marks the tools that act as the Rollbar user", () => {
    const userTools = (Object.keys(TOOL_SCOPES) as ToolName[]).filter(
      actsAsUser,
    );
    expect(userTools.sort()).toEqual([
      "get-agent-task-status",
      "list-agent-tasks",
      "post-item-comment",
      "send-resolve-feedback",
      "start-rca",
      "start-resolve",
    ]);
  });

  it("leaves out the tools a caller can't use when it can't get more scopes", () => {
    expect(registered({ scopes: ["write"] }).sort()).toEqual([
      "send-resolve-feedback",
      "start-rca",
      "start-resolve",
    ]);
    expect(registered({ scopes: [] })).toEqual([]);
  });

  it("needs no read scope for a project token's own project", () => {
    expect(
      registered({ scopes: ["write"], projectToken: true }).sort(),
    ).toEqual(["list-projects", "update-item"]);
    expect(registered({ scopes: [], projectToken: true })).toEqual([
      "list-projects",
    ]);
  });

  it("leaves out the tools that act as a user, for a project token", () => {
    expect(
      registered({ scopes: ["read", "write"], projectToken: true }).sort(),
    ).toEqual(
      (Object.keys(TOOL_SCOPES) as ToolName[])
        .filter((tool) => !actsAsUser(tool))
        .sort(),
    );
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
