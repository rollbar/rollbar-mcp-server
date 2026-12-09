import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { McpServer } from '@modelcontextprotocol/server';
import { registerGetDeploymentsTool } from '../../../src/tools/get-deployments.js';
import type { RollbarAuth } from '../../../src/auth.js';
import { mockSuccessfulDeployResponse, mockErrorResponse } from '../../fixtures/rollbar-responses.js';

vi.mock('../../../src/utils/api.js', () => ({
  makeRollbarRequest: vi.fn()
}));

const rollbarAuth = {
  hasAccountToken: false,
  projects: [
    {
      name: 'default',
      token: 'test-token',
      apiBase: 'https://api.rollbar.com/api/1',
    },
  ],
  resolveProject: vi.fn(() => ({
    name: 'default',
    token: 'test-token',
    apiBase: 'https://api.rollbar.com/api/1',
  })),
  resolveAuthContext: vi.fn(async () => ({
    token: 'test-token',
    tokenType: 'project',
    apiBase: 'https://api.rollbar.com/api/1',
  })),
} as unknown as RollbarAuth;

describe('get-deployments tool', () => {
  let server: McpServer;
  let toolHandler: any;
  let makeRollbarRequestMock: any;

  beforeEach(async () => {
    console.error = vi.fn();
    const { makeRollbarRequest } = await import('../../../src/utils/api.js');
    makeRollbarRequestMock = makeRollbarRequest as any;
    
    server = {
      registerTool: vi.fn((name, config, handler) => {
        toolHandler = handler;
      })
    } as any;
    
    registerGetDeploymentsTool(server, rollbarAuth);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('should register the tool with correct parameters', () => {
    expect(server.registerTool).toHaveBeenCalledWith(
      'get-deployments',
      expect.objectContaining({
        description: 'Get deployments data from Rollbar',
        inputSchema: expect.objectContaining({
          shape: expect.objectContaining({
            limit: expect.any(Object),
            project: expect.any(Object),
          }),
        }),
      }),
      expect.any(Function)
    );
  });

  it('should handle successful API response', async () => {
    makeRollbarRequestMock.mockResolvedValueOnce(mockSuccessfulDeployResponse);

    const result = await toolHandler({ limit: 10 });

    expect(makeRollbarRequestMock).toHaveBeenCalledWith(
      'https://api.rollbar.com/api/1/deploys?limit=10',
      'get-deployments',
      expect.objectContaining({ token: 'test-token' })
    );
    expect(result.content[0].type).toBe('text');
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.environment).toBe('production');
    expect(parsed.revision).toBe('abc123');
  });

  it('should handle API error response (err !== 0)', async () => {
    makeRollbarRequestMock.mockResolvedValueOnce(mockErrorResponse);

    await expect(toolHandler({ limit: 5 })).rejects.toThrow('Rollbar API returned error: Invalid access token');
  });

  it('should handle null/undefined response', async () => {
    makeRollbarRequestMock.mockResolvedValueOnce(null);

    await expect(toolHandler({ limit: 5 })).rejects.toThrow();
  });

  it('should use default limit parameter', async () => {
    makeRollbarRequestMock.mockResolvedValueOnce(mockSuccessfulDeployResponse);

    const result = await toolHandler({ limit: 20 });

    expect(makeRollbarRequestMock).toHaveBeenCalledWith(
      'https://api.rollbar.com/api/1/deploys?limit=20',
      'get-deployments',
      expect.objectContaining({ token: 'test-token' })
    );
  });

  it('should handle exceptions during API call', async () => {
    const error = new Error('Network error');
    makeRollbarRequestMock.mockRejectedValueOnce(error);

    await expect(toolHandler({ limit: 10 })).rejects.toThrow('Network error');
  });

  it('should handle non-Error exceptions', async () => {
    makeRollbarRequestMock.mockRejectedValueOnce('String error');

    await expect(toolHandler({ limit: 10 })).rejects.toThrow('String error');
  });

  it('should validate limit parameter with Zod schema', () => {
    const schemaCall = (server.registerTool as any).mock.calls[0];
    const schema = schemaCall[1].inputSchema.shape;
    
    expect(() => schema.limit.parse(10)).not.toThrow();
    expect(() => schema.limit.parse(0)).not.toThrow();
    expect(() => schema.limit.parse(-1)).not.toThrow();
    expect(() => schema.limit.parse(3.14)).toThrow();
    expect(() => schema.limit.parse('10')).toThrow();
    expect(() => schema.limit.parse(null)).toThrow();
  });

  it('should work with explicit project default', async () => {
    makeRollbarRequestMock.mockResolvedValueOnce(mockSuccessfulDeployResponse);

    const result = await toolHandler({ limit: 10, project: 'default' });

    expect(makeRollbarRequestMock).toHaveBeenCalledWith(
      'https://api.rollbar.com/api/1/deploys?limit=10',
      'get-deployments',
      expect.objectContaining({ token: 'test-token' })
    );
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.environment).toBe('production');
  });

  it('should format response as compact JSON', async () => {
    makeRollbarRequestMock.mockResolvedValueOnce(mockSuccessfulDeployResponse);

    const result = await toolHandler({ limit: 10 });

    const parsedText = JSON.parse(result.content[0].text);
    expect(parsedText).toEqual(mockSuccessfulDeployResponse.result);
    expect(result.content[0].text).toBe(JSON.stringify(parsedText));
  });

  it('should not log deployment response anymore', async () => {
    makeRollbarRequestMock.mockResolvedValueOnce(mockSuccessfulDeployResponse);

    await toolHandler({ limit: 10 });

    expect(console.error).not.toHaveBeenCalled();
  });

  it('should inject project_id as a query param in account mode', async () => {
    vi.mocked(rollbarAuth.resolveAuthContext).mockResolvedValueOnce({
      token: 'acct-token',
      tokenType: 'account',
      projectId: 55,
      apiBase: 'https://api.rollbar.com/api/1',
    });
    makeRollbarRequestMock.mockResolvedValueOnce(mockSuccessfulDeployResponse);

    await toolHandler({ limit: 10, project: 'SomeProject' });

    expect(makeRollbarRequestMock).toHaveBeenCalledWith(
      'https://api.rollbar.com/api/1/deploys?limit=10&project_id=55',
      'get-deployments',
      expect.objectContaining({ token: 'acct-token' })
    );
  });
});
