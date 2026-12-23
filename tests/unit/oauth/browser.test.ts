import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const spawn = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ spawn }));

import { openSystemBrowser } from "../../../src/oauth/browser.js";

const URL_WITH_QUERY = "https://rollbar.com/oauth2/authorize?a=1&b=2";

function fakeChild() {
  const child = Object.assign(new EventEmitter(), { unref: vi.fn() });
  spawn.mockReturnValueOnce(child);
  return child;
}

describe("openSystemBrowser", () => {
  const platform = process.platform;

  beforeEach(() => {
    spawn.mockReset();
  });

  afterEach(() => {
    Object.defineProperty(process, "platform", { value: platform });
  });

  it.each([
    ["darwin", "open", [URL_WITH_QUERY]],
    ["win32", "rundll32", ["url.dll,FileProtocolHandler", URL_WITH_QUERY]],
    ["linux", "xdg-open", [URL_WITH_QUERY]],
  ])("on %s runs %s with the URL as one argument", async (os, command, args) => {
    Object.defineProperty(process, "platform", { value: os });
    const child = fakeChild();

    const opened = openSystemBrowser(URL_WITH_QUERY);
    child.emit("spawn");

    await expect(opened).resolves.toBe(true);
    expect(spawn).toHaveBeenCalledWith(command, args, {
      stdio: "ignore",
      detached: true,
    });
    expect(child.unref).toHaveBeenCalled();
  });

  it("resolves false when the command can't start", async () => {
    const child = fakeChild();
    const opened = openSystemBrowser(URL_WITH_QUERY);
    child.emit("error", new Error("spawn xdg-open ENOENT"));
    await expect(opened).resolves.toBe(false);
  });

  it("resolves false when spawn throws", async () => {
    spawn.mockImplementationOnce(() => {
      throw new Error("EPERM");
    });
    await expect(openSystemBrowser(URL_WITH_QUERY)).resolves.toBe(false);
  });
});
