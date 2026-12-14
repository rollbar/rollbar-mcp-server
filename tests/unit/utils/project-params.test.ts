import { describe, it, expect } from "vitest";
import {
  buildProjectParam,
  buildProjectsParam,
} from "../../../src/utils/project-params.js";

describe("buildProjectParam", () => {
  it("returns an optional free-form string schema when zero projects are configured (account-token-only mode)", () => {
    const schema = buildProjectParam({
      projects: [],
      reachesAnyProject: true,
    });

    // The whole point of this test: with no project-token entries
    // configured, a tool call that omits `project` entirely (the normal
    // single-enabled-project case) must still validate successfully. Before
    // this fix, buildProjectParam() fell through to the multi-project
    // z.enum([]) branch here, which is a required field no value can ever
    // satisfy -- silently breaking every tool in pure account-token mode.
    expect(schema.safeParse(undefined).success).toBe(true);

    // An arbitrary project name/id (resolved dynamically against the
    // account's GET /projects at call time, not a static config list) must
    // also be accepted here -- there's no fixed set of names to enum over.
    expect(schema.safeParse("AnyProjectName").success).toBe(true);
    expect(schema.safeParse("123").success).toBe(true);
  });

  it("returns an optional string schema when exactly one project is configured", () => {
    const schema = buildProjectParam({
      projects: [{ name: "default", token: "t", apiBase: "base" }],
      reachesAnyProject: false,
    });

    expect(schema.safeParse(undefined).success).toBe(true);
    expect(schema.safeParse("default").success).toBe(true);
  });

  it("returns a required string schema naming the configured projects when multiple projects are configured", () => {
    const schema = buildProjectParam({
      projects: [
        { name: "backend", token: "t1", apiBase: "base" },
        { name: "frontend", token: "t2", apiBase: "base" },
      ],
      reachesAnyProject: false,
    });

    expect(schema.safeParse("backend").success).toBe(true);
    expect(schema.safeParse("frontend").success).toBe(true);
    // Not an enum: a login made after the connection opened takes the
    // project's Rollbar name, and resolveAuthContext() rejects a name that
    // nothing knows.
    expect(schema.safeParse("acme-web").success).toBe(true);
    expect(schema.description).toContain("One of: backend, frontend.");
    // Multi-project mode still requires an explicit project — omission is
    // rejected here (unchanged pre-existing behavior).
    expect(schema.safeParse(undefined).success).toBe(false);
  });

  it("returns a free-form string schema (not a static enum) when multiple projects AND an account token are configured", () => {
    const schema = buildProjectParam({
      projects: [
        { name: "backend", token: "t1", apiBase: "base" },
        { name: "frontend", token: "t2", apiBase: "base" },
      ],
      reachesAnyProject: true,
    });

    // Hybrid config: explicit project tokens for "backend"/"frontend", plus
    // an account token that can also reach any other project on the
    // account. Before this fix, this schema was a static z.enum(["backend",
    // "frontend"]) that rejected any other project name at the MCP
    // input-validation layer, before resolveAuthContext()'s working
    // account-token fallback ever ran.
    expect(schema.safeParse("backend").success).toBe(true);
    expect(schema.safeParse("frontend").success).toBe(true);
    expect(schema.safeParse("SomeOtherAccountProject").success).toBe(true);
    expect(schema.safeParse("776050").success).toBe(true);
    expect(schema.safeParse(undefined).success).toBe(true);
  });
});

describe("buildProjectsParam", () => {
  it("accepts one project, a list, or none in account-token mode", () => {
    const schema = buildProjectsParam({ projects: [], reachesAnyProject: true });

    expect(schema.safeParse(undefined).success).toBe(true);
    expect(schema.safeParse("Backend").success).toBe(true);
    expect(schema.safeParse(["Backend", "789"]).success).toBe(true);
    expect(schema.safeParse([]).success).toBe(false);
  });

  it("accepts a list alongside project tokens when an account token is also configured", () => {
    const schema = buildProjectsParam({
      projects: [
        { name: "backend", token: "t1", apiBase: "base" },
        { name: "frontend", token: "t2", apiBase: "base" },
      ],
      reachesAnyProject: true,
    });

    expect(schema.safeParse(undefined).success).toBe(true);
    expect(schema.safeParse(["backend", "frontend"]).success).toBe(true);
  });

  it("names the configured projects, and says one is required without a login, when only project tokens are configured", () => {
    const schema = buildProjectsParam({
      projects: [
        { name: "backend", token: "t1", apiBase: "base" },
        { name: "frontend", token: "t2", apiBase: "base" },
      ],
      reachesAnyProject: false,
    });

    expect(schema.safeParse("backend").success).toBe(true);
    expect(schema.description).toContain("One of: backend, frontend.");
    expect(schema.description).toContain("Required unless logged in");
    // A list, or no project, is for a login made after the connection
    // opened, and resolveProjectScope() refuses both while there's none.
    expect(schema.safeParse(["acme-web", "acme-api"]).success).toBe(true);
    expect(schema.safeParse(undefined).success).toBe(true);
    expect(schema.safeParse([]).success).toBe(false);
  });
});
