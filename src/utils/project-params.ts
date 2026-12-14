import { z } from "zod";
import type { RollbarAuth } from "../auth.js";

type ProjectSource = Pick<RollbarAuth, "projects" | "reachesAnyProject">;

export function buildProjectParam({
  projects,
  reachesAnyProject,
}: ProjectSource) {
  if (projects.length === 0 || reachesAnyProject) {
    // Account-token mode (no project-token entries configured, or a hybrid
    // config combining explicit project tokens with an account token): the
    // set of valid project names/ids is dynamic (resolved from the account
    // token's GET /projects at call time) and/or includes projects beyond
    // whatever is explicitly listed, so it can't be constrained to a static
    // zod enum of just the configured names. Accept any string (name or
    // numeric id) and let resolveAuthContext()/resolveProjectId() validate
    // and report available names on a miss.
    return z
      .string()
      .optional()
      .describe(
        "Project name or numeric id (optional when the account has exactly one enabled project)",
      );
  }
  if (projects.length === 1) {
    return z
      .string()
      .optional()
      .describe("Project name (optional when only one project is configured)");
  }
  // Project tokens only. Not an enum of their names: the schema is fixed when
  // the connection opens, and a login made after that is used in place of
  // the project tokens, by its projects' Rollbar names or ids.
  // resolveAuthContext() rejects an unknown name and lists the right ones.
  const names = projects.map((p) => p.name).join(", ");
  return z
    .string()
    .describe(
      `Project name. One of: ${names}. While logged in to Rollbar, the project's Rollbar name or id.`,
    );
}

/**
 * Like buildProjectParam(), but for endpoints that can query several projects
 * in one request: it also accepts a list, and an omitted project means every
 * project the token can read. Pair with resolveProjectScope().
 */
export function buildProjectsParam(source: ProjectSource) {
  const projects = z.union([z.string(), z.array(z.string()).min(1)]);
  if (source.projects.length > 1 && !source.reachesAnyProject) {
    // Project tokens only: each reaches just its own project, so one must be
    // named while there's no login. A list, or no project, is accepted all
    // the same, as any name is in buildProjectParam(), for a login made after
    // the connection opened. Without one, resolveProjectScope() refuses both
    // and names the projects.
    const names = source.projects.map((p) => p.name).join(", ");
    return projects
      .optional()
      .describe(
        `Project name. One of: ${names}. Required unless logged in to Rollbar. While logged in, the project's Rollbar name or id, or a list of them; omit for every project.`,
      );
  }
  return projects
    .optional()
    .describe(
      "Project name or id, or a list of them. Omit for every project the token can read. A list needs an account or user token.",
    );
}
