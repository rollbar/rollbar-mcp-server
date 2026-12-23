import { describe, expect, it } from "vitest";
import { getOAuthSettings } from "../../../src/oauth/settings.js";

describe("getOAuthSettings", () => {
  it("defaults to production and builds the endpoints from the issuer", () => {
    expect(getOAuthSettings({})).toEqual({
      issuer: "https://rollbar.com",
      resource: "https://api.rollbar.com",
      clientId: "rollbar-mcp",
      scope: "openid profile email offline_access read write",
      authorizationEndpoint: "https://rollbar.com/oauth2/authorize",
      tokenEndpoint: "https://rollbar.com/oauth2/token",
      revocationEndpoint: "https://rollbar.com/oauth2/revoke",
    });
  });

  it("takes the issuer and resource from the environment, without trailing slashes", () => {
    const settings = getOAuthSettings({
      ROLLBAR_OAUTH_ISSUER: " http://localhost:8080/ ",
      ROLLBAR_OAUTH_RESOURCE: "http://localhost:3000/",
    });
    expect(settings.issuer).toBe("http://localhost:8080");
    expect(settings.resource).toBe("http://localhost:3000");
    expect(settings.tokenEndpoint).toBe("http://localhost:8080/oauth2/token");
  });

  it("ignores empty values", () => {
    expect(getOAuthSettings({ ROLLBAR_OAUTH_ISSUER: "  " }).issuer).toBe(
      "https://rollbar.com",
    );
  });

  it.each(["not a url", "ftp://rollbar.com"])(
    "refuses an issuer of %j",
    (value) => {
      expect(() => getOAuthSettings({ ROLLBAR_OAUTH_ISSUER: value })).toThrow(
        /ROLLBAR_OAUTH_ISSUER must be an http\(s\) URL/,
      );
    },
  );

  // The SDK refuses to send a token request without TLS off loopback.
  it.each(["http://rollbar.example", "http://10.0.0.5:8000"])(
    "refuses a plain http issuer off loopback: %j",
    (value) => {
      expect(() => getOAuthSettings({ ROLLBAR_OAUTH_ISSUER: value })).toThrow(
        `ROLLBAR_OAUTH_ISSUER must use https unless it's on localhost, got "${value}".`,
      );
    },
  );

  it.each([
    "http://localhost:8080",
    "http://127.0.0.1:8000",
    "http://rollbar.localhost",
  ])("accepts a plain http issuer on loopback: %j", (value) => {
    expect(getOAuthSettings({ ROLLBAR_OAUTH_ISSUER: value }).issuer).toBe(
      value,
    );
  });
});
