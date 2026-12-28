import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  authHeaders,
  makeRollbarRequest,
  sendWithAccess,
} from "../../../src/utils/api.js";

const url = "https://api.rollbar.com/api/1/item/1";

function response(status: number, body: unknown = { err: 0, result: {} }) {
  return new Response(JSON.stringify(body), {
    status,
    statusText: status === 401 ? "Unauthorized" : "",
  });
}

function headersOf(call: unknown): Record<string, string> {
  return (call as [string, RequestInit])[1].headers as Record<string, string>;
}

describe("authHeaders", () => {
  it("sends an OAuth access token as Bearer, and nothing else", () => {
    expect(authHeaders({ token: "jwt", tokenType: "oauth" })).toEqual({
      Authorization: "Bearer jwt",
    });
  });

  it.each(["project", "account", "user"] as const)(
    "sends a %s token in X-Rollbar-Access-Token, and nothing else",
    (tokenType) => {
      expect(authHeaders({ token: "tok", tokenType })).toEqual({
        "X-Rollbar-Access-Token": "tok",
      });
    },
  );
});

describe("sendWithAccess", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("renews a refused login token once and sends the request again", async () => {
    fetchMock
      .mockResolvedValueOnce(response(401))
      .mockResolvedValueOnce(response(200));
    const renew = vi.fn(async () => "jwt-2");

    const result = await sendWithAccess(
      url,
      { token: "jwt-1", tokenType: "oauth", renew },
      { method: "POST", body: "{}", headers: { Accept: "application/json" } },
    );

    expect(result.status).toBe(200);
    expect(renew).toHaveBeenCalledWith("jwt-1");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(headersOf(fetchMock.mock.calls[0]).Authorization).toBe(
      "Bearer jwt-1",
    );
    expect(headersOf(fetchMock.mock.calls[1])).toEqual({
      Accept: "application/json",
      Authorization: "Bearer jwt-2",
    });
    expect(fetchMock.mock.calls[1][1]).toMatchObject({
      method: "POST",
      body: "{}",
    });
  });

  it("sends the token renewed earlier in the call, so it isn't refused first", async () => {
    fetchMock.mockResolvedValueOnce(response(200));
    const renew = vi.fn();

    await sendWithAccess(url, {
      token: "jwt-1",
      tokenType: "oauth",
      renew,
      currentToken: () => "jwt-2",
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(headersOf(fetchMock.mock.calls[0]).Authorization).toBe(
      "Bearer jwt-2",
    );
    expect(renew).not.toHaveBeenCalled();
  });

  it("returns the 401 when the renewed token is the same one", async () => {
    fetchMock.mockResolvedValueOnce(response(401));
    const renew = vi.fn(async () => "jwt-1");

    const result = await sendWithAccess(url, {
      token: "jwt-1",
      tokenType: "oauth",
      renew,
    });

    expect(result.status).toBe(401);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("never retries a token that can't be renewed", async () => {
    fetchMock.mockResolvedValueOnce(response(401));

    const result = await sendWithAccess(url, {
      token: "tok",
      tokenType: "account",
    });

    expect(result.status).toBe(401);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("fails with the renewal's error, such as a login that has ended, and lets go of the 401's body", async () => {
    const cancel = vi.fn();
    fetchMock.mockResolvedValueOnce(
      new Response(new ReadableStream({ cancel }), { status: 401 }),
    );
    const renew = vi.fn(async () => {
      throw new Error("The Rollbar login has ended");
    });

    await expect(
      sendWithAccess(url, { token: "jwt-1", tokenType: "oauth", renew }),
    ).rejects.toThrow("The Rollbar login has ended");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalled();
  });

  it("sends the renewed request even when the 401's body has already failed", async () => {
    fetchMock
      .mockResolvedValueOnce(
        new Response(
          new ReadableStream({
            start(controller) {
              controller.error(new Error("aborted"));
            },
          }),
          { status: 401 },
        ),
      )
      .mockResolvedValueOnce(response(200));
    const renew = vi.fn(async () => "jwt-2");

    const result = await sendWithAccess(url, {
      token: "jwt-1",
      tokenType: "oauth",
      renew,
    });

    expect(result.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("doesn't renew after other errors", async () => {
    fetchMock.mockResolvedValueOnce(response(403));
    const renew = vi.fn();

    const result = await sendWithAccess(url, {
      token: "jwt-1",
      tokenType: "oauth",
      renew,
    });

    expect(result.status).toBe(403);
    expect(renew).not.toHaveBeenCalled();
  });
});

describe("makeRollbarRequest with an OAuth access token", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("sends Bearer with the usual headers", async () => {
    fetchMock.mockResolvedValueOnce(response(200));

    await makeRollbarRequest(url, "get-item-details", {
      token: "jwt",
      tokenType: "oauth",
    });

    const headers = headersOf(fetchMock.mock.calls[0]);
    expect(headers.Authorization).toBe("Bearer jwt");
    expect(headers.Accept).toBe("application/json");
    expect(headers["User-Agent"]).toMatch(/\(tool: get-item-details\)$/);
    expect(headers).not.toHaveProperty("X-Rollbar-Access-Token");
  });

  it("says to log in again when the token is refused", async () => {
    fetchMock.mockResolvedValueOnce(
      response(401, { message: "Invalid token" }),
    );

    await expect(
      makeRollbarRequest(url, "get-item-details", {
        token: "jwt",
        tokenType: "oauth",
      }),
    ).rejects.toThrow(
      "Rollbar API error: Invalid token (HTTP 401 Unauthorized) (Rollbar refused the OAuth access token. Log in to Rollbar again.)",
    );
  });

  it("names the user's permissions and the login's scopes on a 403", async () => {
    fetchMock.mockResolvedValueOnce(response(403, { message: "Forbidden" }));

    await expect(
      makeRollbarRequest(url, "update-item", {
        token: "jwt",
        tokenType: "oauth",
      }),
    ).rejects.toThrow(/logged-in Rollbar user .* or the login lacks the scope/);
  });
});

describe("sendWithAccess request timeout", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("gives every request an abort signal", async () => {
    fetchMock.mockResolvedValueOnce(response(200));

    await sendWithAccess(url, { token: "tok", tokenType: "project" });

    const init = (fetchMock.mock.calls[0] as [string, RequestInit])[1];
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("fails with a timeout error when the API never answers", async () => {
    const controller = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(controller.signal);
    fetchMock.mockImplementationOnce(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener("abort", () =>
            reject(new Error("This operation was aborted")),
          );
        }),
    );

    const pending = sendWithAccess(url, { token: "tok", tokenType: "project" });
    controller.abort();

    await expect(pending).rejects.toThrow(
      "Rollbar API request timed out after 60s",
    );
  });

  it("still honours a signal passed by the caller", async () => {
    fetchMock.mockResolvedValueOnce(response(200));
    const caller = new AbortController();

    await sendWithAccess(
      url,
      { token: "tok", tokenType: "project" },
      { signal: caller.signal },
    );
    caller.abort();

    const init = (fetchMock.mock.calls[0] as [string, RequestInit])[1];
    expect(init.signal?.aborted).toBe(true);
  });
});
