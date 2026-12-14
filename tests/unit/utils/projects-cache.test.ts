import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

describe("projects-cache", () => {
  let fetchMock: any;
  let getProjects: any;
  let resolveProjectId: any;
  let __resetProjectsCacheForTests: any;
  let __cachedTokenCountForTests: any;

  const token = "acct-token";
  const apiBase = "https://api.rollbar.com/api/1";
  const access = { token, tokenType: "account" as const, apiBase };

  function jsonResponse(body: unknown, ok = true, status = 200) {
    return {
      ok,
      status,
      statusText: ok ? "OK" : "Error",
      json: vi.fn().mockResolvedValue(body),
    };
  }

  beforeEach(async () => {
    fetchMock = vi.fn();
    global.fetch = fetchMock;
    vi.resetModules();

    const mod = await import("../../../src/utils/projects-cache.js");
    getProjects = mod.getProjects;
    resolveProjectId = mod.resolveProjectId;
    __resetProjectsCacheForTests = mod.__resetProjectsCacheForTests;
    __cachedTokenCountForTests = mod.__cachedTokenCountForTests;
    __resetProjectsCacheForTests();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  const allProjects = [
    { id: 1, name: "Backend", status: "enabled" },
    { id: 2, name: "Frontend", status: "enabled" },
    { id: 3, name: "Old-Disabled", status: "disabled" },
  ];

  it("fetches GET /projects once and filters out disabled projects", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ err: 0, result: allProjects }),
    );

    const projects = await getProjects(access);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      `${apiBase}/projects`,
      expect.objectContaining({
        headers: expect.objectContaining({ "X-Rollbar-Access-Token": token }),
      }),
    );
    expect(projects).toHaveLength(2);
    expect(projects.map((p: any) => p.name)).toEqual(["Backend", "Frontend"]);
  });

  it("reuses the cache on subsequent calls instead of refetching", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ err: 0, result: allProjects }),
    );

    await getProjects(access);
    await getProjects(access);
    await getProjects(access);

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("fetches the list again once it's 10 minutes old", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      fetchMock
        .mockResolvedValueOnce(jsonResponse({ err: 0, result: allProjects }))
        .mockResolvedValueOnce(
          jsonResponse({ err: 0, result: allProjects.slice(0, 1) }),
        );

      await getProjects(access);
      vi.advanceTimersByTime(10 * 60 * 1000 - 1);
      await expect(getProjects(access)).resolves.toHaveLength(2);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(1);
      await expect(getProjects(access)).resolves.toHaveLength(1);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps only each project's id, name and status", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        err: 0,
        result: [
          {
            id: 1,
            name: "Backend",
            status: "enabled",
            account_id: 9,
            settings_data: { grouping: { rules: ["a long list"] } },
          },
        ],
      }),
    );

    await expect(getProjects(access)).resolves.toEqual([
      { id: 1, name: "Backend", status: "enabled" },
    ]);
  });

  it("drops a list older than 10 minutes when another token's list is stored", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      fetchMock.mockResolvedValue(
        jsonResponse({ err: 0, result: allProjects }),
      );

      await getProjects(access);
      vi.advanceTimersByTime(10 * 60 * 1000 - 1);
      await getProjects({ ...access, token: "second-token" });
      expect(__cachedTokenCountForTests()).toBe(2);

      vi.advanceTimersByTime(1);
      await getProjects({ ...access, token: "third-token" });
      // The first token's list expired, so only the other two are left.
      expect(__cachedTokenCountForTests()).toBe(2);
      expect(fetchMock).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("fetches again after a first fetch failed, rather than serving an empty list", async () => {
    fetchMock
      .mockRejectedValueOnce(new Error("network error"))
      .mockResolvedValueOnce(jsonResponse({ err: 0, result: allProjects }));

    await expect(getProjects(access)).rejects.toThrow(/network error/);

    await expect(getProjects(access)).resolves.toHaveLength(2);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("resolves a project name to an id, case-insensitively", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ err: 0, result: allProjects }),
    );

    const id = await resolveProjectId(access, "backend");
    expect(id).toBe(1);
  });

  it("passes through a numeric id string without needing a name match", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ err: 0, result: allProjects }),
    );

    const id = await resolveProjectId(access, "2");
    expect(id).toBe(2);
  });

  it("refreshes the cache once on a lookup miss, then retries the match", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ err: 0, result: allProjects }))
      .mockResolvedValueOnce(
        jsonResponse({
          err: 0,
          result: [
            ...allProjects,
            { id: 4, name: "NewProject", status: "enabled" },
          ],
        }),
      );

    // Prime the cache with the original list first.
    await getProjects(access);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const id = await resolveProjectId(access, "NewProject");

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(id).toBe(4);
  });

  it("throws an error listing available project names after refresh-once still misses", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ err: 0, result: allProjects }));

    let thrown: Error | undefined;
    try {
      await resolveProjectId(access, "DoesNotExist");
    } catch (error) {
      thrown = error as Error;
    }

    expect(thrown?.message).toMatch(/Unknown project "DoesNotExist"/);
    expect(thrown?.message).toMatch(/Backend.*Frontend/);
    // Confirms the refresh-once behavior actually happened (initial fetch +
    // one refresh-on-miss).
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("auto-selects the single enabled project as default when no project param is given", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        err: 0,
        result: [{ id: 7, name: "Solo", status: "enabled" }],
      }),
    );

    const id = await resolveProjectId(access, undefined);
    expect(id).toBe(7);
  });

  it("throws when no project param is given and multiple projects are enabled", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ err: 0, result: allProjects }),
    );

    await expect(resolveProjectId(access, undefined)).rejects.toThrow(
      /Multiple projects available/,
    );
  });

  it("filters out disabled projects entirely from resolution", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ err: 0, result: allProjects }),
    );

    await expect(
      resolveProjectId(access, "Old-Disabled"),
    ).rejects.toThrow();
  });

  it("throws when the API responds with a non-ok status", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({}, false, 403),
    );

    await expect(getProjects(access)).rejects.toThrow(
      /Failed to fetch Rollbar projects/,
    );
  });

  it("throws when the API responds with err !== 0", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ err: 1, message: "boom" }),
    );

    await expect(getProjects(access)).rejects.toThrow(/boom/);
  });

  it("retries against the API instead of replaying a stale rejection after a failed fetch", async () => {
    fetchMock
      .mockRejectedValueOnce(new Error("network error"))
      .mockResolvedValueOnce(jsonResponse({ err: 0, result: allProjects }));

    await expect(getProjects(access)).rejects.toThrow(
      /network error/,
    );

    // Before the fix, the rejected fetchPromise stayed cached forever, so
    // this lookup miss (name not found in the empty post-failure cache)
    // would retry against that same dead rejected promise instead of
    // hitting the API again -- account-token mode would stay broken until
    // process restart even though the underlying issue (e.g. a transient
    // network blip) had already cleared up.
    const id = await resolveProjectId(access, "Backend");

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(id).toBe(1);
  });

  it("retries once when the initial cache is empty and finds a single project after refresh", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ err: 0, result: [] }))
      .mockResolvedValueOnce(
        jsonResponse({
          err: 0,
          result: [{ id: 3, name: "JustAdded", status: "enabled" }],
        }),
      );

    const id = await resolveProjectId(access, undefined);

    expect(id).toBe(3);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("throws 'no enabled projects' when still empty after the refresh", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ err: 0, result: [] }));

    await expect(resolveProjectId(access, undefined)).rejects.toThrow(
      /No enabled Rollbar projects found/,
    );
  });

  describe("overlapping refreshes", () => {
    const withNew = [...allProjects, { id: 4, name: "New", status: "enabled" }];

    // Two lookups miss "New" at once, so each starts a refresh. The first
    // refresh is held until `finishFirst` is called; the second finishes at
    // once with a list that has "New".
    async function startTwoRefreshes() {
      fetchMock.mockResolvedValueOnce(
        jsonResponse({ err: 0, result: allProjects }),
      );
      await getProjects(access);
      let finishFirst!: (response: unknown) => void;
      let failFirst!: (error: Error) => void;
      fetchMock
        .mockImplementationOnce(
          () =>
            new Promise((resolve, reject) => {
              finishFirst = resolve;
              failFirst = reject;
            }),
        )
        .mockResolvedValueOnce(jsonResponse({ err: 0, result: withNew }));

      const first = resolveProjectId(access, "New");
      const second = resolveProjectId(access, "New");
      expect(await second).toBe(4);
      return { first, finishFirst, failFirst };
    }

    it("keeps the newer list when an older refresh finishes after it", async () => {
      const { first, finishFirst } = await startTwoRefreshes();

      finishFirst(jsonResponse({ err: 0, result: allProjects }));
      await expect(first).rejects.toThrow(/Unknown project "New"/);

      expect(await resolveProjectId(access, "New")).toBe(4);
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    it("keeps the newer list when an older refresh fails after it", async () => {
      const { first, failFirst } = await startTwoRefreshes();

      failFirst(new Error("network error"));
      await expect(first).rejects.toThrow(/network error/);

      expect(await resolveProjectId(access, "New")).toBe(4);
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });
  });
});
