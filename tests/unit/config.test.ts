import { describe, it, expect, vi, beforeEach } from 'vitest';

describe('config utilities', () => {
  let getUserAgent: any;
  let packageVersion: string;

  beforeEach(async () => {
    vi.resetModules();
    const packageJsonModule = await import('../../package.json', { with: { type: 'json' } });
    packageVersion = packageJsonModule.default.version;

    // Importing config.ts reads no configuration, so no token is needed.
    const configModule = await import('../../src/config.js');
    getUserAgent = configModule.getUserAgent;
  });

  describe('getUserAgent', () => {
    it('should generate correct user agent string with tool name', () => {
      const userAgent = getUserAgent('get-item-details');
      expect(userAgent).toBe(`rollbar-mcp-server/${packageVersion} (tool: get-item-details)`);
    });

    it('should handle different tool names', () => {
      expect(getUserAgent('list-items')).toBe(`rollbar-mcp-server/${packageVersion} (tool: list-items)`);
      expect(getUserAgent('update-item')).toBe(`rollbar-mcp-server/${packageVersion} (tool: update-item)`);
      expect(getUserAgent('get-version')).toBe(`rollbar-mcp-server/${packageVersion} (tool: get-version)`);
      expect(getUserAgent('get-deployments')).toBe(`rollbar-mcp-server/${packageVersion} (tool: get-deployments)`);
      expect(getUserAgent('get-top-items')).toBe(`rollbar-mcp-server/${packageVersion} (tool: get-top-items)`);
    });

    it('should handle tool names with special characters', () => {
      expect(getUserAgent('custom-tool-123')).toBe(`rollbar-mcp-server/${packageVersion} (tool: custom-tool-123)`);
    });

    it('should handle empty string tool name', () => {
      expect(getUserAgent('')).toBe(`rollbar-mcp-server/${packageVersion} (tool: )`);
    });
  });
});
