import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { McpServer } from '@modelcontextprotocol/server';
import { registerListProjectsTool } from '../../../src/tools/list-projects.js';
import type { RollbarAuth } from '../../../src/auth.js';

vi.mock('../../../src/utils/projects-cache.js', () => ({
  getProjects: vi.fn(),
}));

const rollbarAuth = {
  projects: [
    {
      name: 'default',
      token: 'test-token',
      apiBase: 'https://api.rollbar.com/api/1',
    },
  ],
  getAccountModeInfo: vi.fn(async () => ({ active: false })),
} as unknown as RollbarAuth;

describe('list-projects tool', () => {
  let server: McpServer;
  let toolHandler: (args: Record<string, unknown>) => Promise<{ content: Array<{ type: string; text: string }> }>;

  beforeEach(async () => {
    vi.mocked(rollbarAuth.getAccountModeInfo).mockResolvedValue({ active: false });

    server = {
      registerTool: vi.fn((_name, _config, handler) => {
        toolHandler = handler as typeof toolHandler;
      }),
    } as any;
    registerListProjectsTool(server, rollbarAuth);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('should register the tool with name list-projects', () => {
    expect(server.registerTool).toHaveBeenCalledWith(
      'list-projects',
      expect.objectContaining({
        description: 'List configured Rollbar projects available to this MCP server',
        inputSchema: expect.objectContaining({
          shape: {},
        }),
      }),
      expect.any(Function)
    );
  });

  it('should return project names and apiBase but NOT tokens', async () => {
    const result = await toolHandler({});
    const content = JSON.parse(result.content[0].text) as Array<{
      name: string;
      apiBase: string;
      token?: string;
    }>;

    expect(content).toHaveLength(1);
    expect(content[0]).toEqual({
      name: 'default',
      apiBase: 'https://api.rollbar.com/api/1',
    });
    expect(content[0]).not.toHaveProperty('token');
  });

  it('should return text content type', async () => {
    const result = await toolHandler({});
    expect(result.content[0].type).toBe('text');
    expect(() => JSON.parse(result.content[0].text)).not.toThrow();
  });

  describe('account mode', () => {
    it('is API-backed: calls GET /projects (via the cache) and returns real projects with id/name/status', async () => {
      const { getProjects } = await import('../../../src/utils/projects-cache.js');
      vi.mocked(rollbarAuth.getAccountModeInfo).mockResolvedValue({
        active: true,
        access: {
          token: 'acct-token',
          tokenType: 'account',
          apiBase: 'https://api.rollbar.com/api/1',
        },
      });
      (getProjects as any).mockResolvedValue([
        { id: 1, name: 'Backend', status: 'enabled' },
        { id: 2, name: 'Frontend', status: 'enabled' },
      ]);

      const result = await toolHandler({});
      const content = JSON.parse(result.content[0].text);

      expect(getProjects).toHaveBeenCalledWith({
        token: 'acct-token',
        tokenType: 'account',
        apiBase: 'https://api.rollbar.com/api/1',
      });
      expect(content).toEqual([
        { id: 1, name: 'Backend', status: 'enabled' },
        { id: 2, name: 'Frontend', status: 'enabled' },
      ]);
    });

    it('never returns a token field in account mode', async () => {
      const { getProjects } = await import('../../../src/utils/projects-cache.js');
      vi.mocked(rollbarAuth.getAccountModeInfo).mockResolvedValue({
        active: true,
        access: {
          token: 'acct-token',
          tokenType: 'account',
          apiBase: 'https://api.rollbar.com/api/1',
        },
      });
      (getProjects as any).mockResolvedValue([
        { id: 1, name: 'Backend', status: 'enabled' },
      ]);

      const result = await toolHandler({});
      const content = JSON.parse(result.content[0].text);

      expect(content[0]).not.toHaveProperty('token');
    });
  });
});
