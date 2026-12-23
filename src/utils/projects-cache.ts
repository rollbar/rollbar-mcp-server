import type { ApiAccess } from "../auth.js";
import { RollbarApiResponse } from "../types/index.js";
import { sendWithAccess } from "./api.js";
import { accessCacheKey } from "./cache-key.js";

/** What's kept of each project: all that list-projects and lookups use. */
export interface RollbarProject {
  id: number;
  name: string;
  status: string;
}

interface CacheEntry {
  projects: RollbarProject[];
  /** When `projects` was fetched, or 0 when it never was. */
  fetchedAt: number;
  fetchPromise?: Promise<RollbarProject[]>;
}

// Cache is keyed by accessCacheKey() so different tokens or api bases don't
// collide. An entry is used for this long, so a project that's added,
// renamed or removed shows up in list-projects within that time. A lookup
// miss refetches at once.
const MAX_AGE_MS = 10 * 60 * 1000;

const cache = new Map<string, CacheEntry>();

// A hosted server sees a new token for every caller, and an OAuth access
// token lasts 15 minutes, so the oldest tokens' entries are dropped past
// this many.
const MAX_CACHED_TOKENS = 1000;

function remember(key: string, entry: CacheEntry): void {
  // An entry older than MAX_AGE_MS is never served again, only fetched
  // anew, and one kept under a replaced token is never even looked up. So
  // they're dropped, rather than held until MAX_CACHED_TOKENS is reached.
  const now = Date.now();
  for (const [other, cached] of cache) {
    if (!cached.fetchPromise && now - cached.fetchedAt >= MAX_AGE_MS) {
      cache.delete(other);
    }
  }
  cache.delete(key);
  cache.set(key, entry);
  while (cache.size > MAX_CACHED_TOKENS) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

async function fetchProjects(access: ApiAccess): Promise<RollbarProject[]> {
  const response = await sendWithAccess(`${access.apiBase}/projects`, access, {
    headers: { Accept: "application/json" },
  });

  if (!response.ok) {
    throw new Error(
      `Failed to fetch Rollbar projects: ${response.status} ${response.statusText}`,
    );
  }

  const body = (await response.json()) as RollbarApiResponse<RollbarProject[]>;
  if (body.err !== 0) {
    throw new Error(
      `Rollbar API returned error fetching projects: ${
        body.message || `Unknown error (code: ${body.err})`
      }`,
    );
  }

  // Only what's used is kept: a hosted server caches up to
  // MAX_CACHED_TOKENS lists, and the API returns more about each project.
  return (body.result || [])
    .filter((p) => p.status === "enabled")
    .map(({ id, name, status }) => ({ id, name, status }));
}

async function getOrFetch(
  access: ApiAccess,
  forceRefresh: boolean,
): Promise<RollbarProject[]> {
  const key = accessCacheKey(access);
  const entry = cache.get(key);

  if (entry && !forceRefresh) {
    if (entry.fetchPromise) {
      return entry.fetchPromise;
    }
    if (Date.now() - entry.fetchedAt < MAX_AGE_MS) {
      return entry.projects;
    }
  }

  const fetchPromise = fetchProjects(access);
  const previous: CacheEntry = {
    projects: entry?.projects ?? [],
    fetchedAt: entry?.fetchedAt ?? 0,
  };
  const pending: CacheEntry = { ...previous, fetchPromise };
  remember(key, pending);
  // A forced refresh can start while this fetch runs, and finish first. So
  // this fetch's result, or the list it replaced, is only saved while the
  // entry is still this fetch's.
  const isCurrent = () => cache.get(key) === pending;
  try {
    const projects = await fetchPromise;
    if (isCurrent()) {
      remember(key, { projects, fetchedAt: Date.now() });
    }
    return projects;
  } catch (error) {
    // Fetch failed: drop the rejected promise from the cache so the next
    // call retries against the API instead of replaying this same
    // rejection forever, while preserving any previously successful
    // project list (and when it was fetched) for the caller to fall back on.
    if (isCurrent()) {
      remember(key, previous);
    }
    throw error;
  }
}

/**
 * Returns the cached list of enabled projects for this account token,
 * fetching from GET /projects on first use and once the list is older than
 * MAX_AGE_MS. resolveProjectId also refetches on a lookup miss.
 */
export async function getProjects(
  access: ApiAccess,
): Promise<RollbarProject[]> {
  return getOrFetch(access, false);
}

function matchProject(
  projects: RollbarProject[],
  identifier: string,
): RollbarProject | undefined {
  const trimmed = identifier.trim();
  if (/^\d+$/.test(trimmed)) {
    const numericId = Number(trimmed);
    const byId = projects.find((p) => p.id === numericId);
    if (byId) return byId;
  }
  const lower = trimmed.toLowerCase();
  return projects.find((p) => p.name.toLowerCase() === lower);
}

/**
 * Resolves a `project` request param (name, case-insensitive, or numeric id)
 * to a Rollbar project id using the cached project list for this account
 * token. If there's no match, the cache is refreshed once (in case a new
 * project was added since the last fetch) and the match retried before
 * throwing an error listing the available project names.
 *
 * If `project` is undefined and the account has exactly one enabled
 * project, that project is auto-selected as the default.
 */
export async function resolveProjectId(
  access: ApiAccess,
  project: string | undefined,
): Promise<number> {
  let projects = await getProjects(access);

  if (project === undefined) {
    if (projects.length === 1) {
      return projects[0].id;
    }
    if (projects.length === 0) {
      // Give the refresh-once behavior a chance in case the cache was
      // populated before any projects existed on the account.
      projects = await getOrFetch(access, true);
      if (projects.length === 1) {
        return projects[0].id;
      }
    }
    throw new Error(
      projects.length === 0
        ? "No enabled Rollbar projects found for this account token."
        : `Multiple projects available on this account token. Specify a project. Available: ${projects.map((p) => p.name).join(", ")}`,
    );
  }

  const match = matchProject(projects, project);
  if (match) {
    return match.id;
  }

  // Lookup miss: refresh once in case a new project was added, then retry.
  const refreshed = await getOrFetch(access, true);
  const retryMatch = matchProject(refreshed, project);
  if (retryMatch) {
    return retryMatch.id;
  }

  throw new Error(
    `Unknown project "${project}". Available: ${refreshed.map((p) => p.name).join(", ")}`,
  );
}

/** Test-only: how many tokens have an entry. */
export function __cachedTokenCountForTests(): number {
  return cache.size;
}

/** Test-only helper to reset the cache between tests. */
export function __resetProjectsCacheForTests(): void {
  cache.clear();
}
