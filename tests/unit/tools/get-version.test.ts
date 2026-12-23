import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { McpServer } from '@modelcontextprotocol/server';
import { registerGetVersionTool } from '../../../src/tools/get-version.js';
import type { RollbarAuth } from '../../../src/auth.js';
import { mockSuccessfulVersionResponse, mockErrorResponse } from '../../fixtures/rollbar-responses.js';

vi.mock('../../../src/utils/api.js', () => ({
  makeRollbarRequest: vi.fn()
}));

const rollbarAuth = {
  reachesAnyProject: false,
  projects: [
    {
      name: 'default',
      token: 'test-token',
      apiBase: 'https://api.rollbar.com/api/1',
    },
  ],
  resolveAuthContext: vi.fn(async () => ({
    token: 'test-token',
    tokenType: 'project',
    apiBase: 'https://api.rollbar.com/api/1',
  })),
} as unknown as RollbarAuth;

describe('get-version tool', () => {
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
    
    registerGetVersionTool(server, rollbarAuth);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('should register the tool with correct parameters', () => {
    expect(server.registerTool).toHaveBeenCalledWith(
      'get-version',
      expect.objectContaining({
        description: 'Get version details for a Rollbar project',
        inputSchema: expect.objectContaining({
          shape: expect.objectContaining({
            version: expect.any(Object),
            environment: expect.any(Object),
            project: expect.any(Object),
          }),
        }),
      }),
      expect.any(Function)
    );
  });

  it('should handle successful API response', async () => {
    makeRollbarRequestMock.mockResolvedValueOnce(mockSuccessfulVersionResponse);

    const result = await toolHandler({ version: 'v1.2.3', environment: 'staging' });

    expect(makeRollbarRequestMock).toHaveBeenCalledWith(
      'https://api.rollbar.com/api/1/versions/v1.2.3?environment=staging',
      'get-version',
      expect.objectContaining({ token: 'test-token' })
    );
    expect(result.content[0].type).toBe('text');
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.version).toBe('v1.2.3');
    expect(parsed.environment).toBe('production');
  });

  it('should use default environment parameter', async () => {
    makeRollbarRequestMock.mockResolvedValueOnce(mockSuccessfulVersionResponse);

    const result = await toolHandler({ version: 'abc123', environment: 'production' });

    expect(makeRollbarRequestMock).toHaveBeenCalledWith(
      'https://api.rollbar.com/api/1/versions/abc123?environment=production',
      'get-version',
      expect.objectContaining({ token: 'test-token' })
    );
  });

  it('should handle API error response (err !== 0)', async () => {
    makeRollbarRequestMock.mockResolvedValueOnce(mockErrorResponse);

    await expect(toolHandler({ version: 'v1.2.3', environment: 'production' })).rejects.toThrow('Rollbar API returned error: Invalid access token');
  });

  it('should handle null/undefined response', async () => {
    makeRollbarRequestMock.mockResolvedValueOnce(null);

    await expect(toolHandler({ version: 'v1.2.3', environment: 'production' })).rejects.toThrow();
  });

  it('should handle exceptions during API call', async () => {
    const error = new Error('Network error');
    makeRollbarRequestMock.mockRejectedValueOnce(error);

    await expect(toolHandler({ version: 'v1.2.3', environment: 'production' })).rejects.toThrow('Network error');
  });

  it('should handle non-Error exceptions', async () => {
    makeRollbarRequestMock.mockRejectedValueOnce('String error');

    await expect(toolHandler({ version: 'v1.2.3', environment: 'production' })).rejects.toThrow('String error');
  });

  it('should validate version parameter with Zod schema', () => {
    const schemaCall = (server.registerTool as any).mock.calls[0];
    const schema = schemaCall[1].inputSchema.shape;
    
    // Test coercion for version
    expect(schema.version.parse('v1.2.3')).toBe('v1.2.3');
    expect(schema.version.parse(123)).toBe('123'); // coerce to string
    expect(schema.version.parse(null)).toBe('null'); // coerce null to string
    expect(schema.version.parse(undefined)).toBe('undefined'); // coerce undefined to string
  });

  it('should refuse a version the URL would read as a step in the path', () => {
    const schema = (server.registerTool as any).mock.calls[0][1].inputSchema.shape;

    for (const version of ['', '.', '..']) {
      expect(schema.version.safeParse(version).success).toBe(false);
    }
    expect(schema.version.parse('...')).toBe('...');
  });

  it('should validate environment parameter with Zod schema', () => {
    const schemaCall = (server.registerTool as any).mock.calls[0];
    const schema = schemaCall[1].inputSchema.shape;
    
    // Test coercion and default value for environment
    expect(schema.environment.parse('staging')).toBe('staging');
    expect(schema.environment.parse(123)).toBe('123'); // coerce to string
    expect(schema.environment.parse(undefined)).toBe('production'); // default value
    expect(schema.environment.parse(null)).toBe('null'); // coerce null to string
  });

  it('should format response as compact JSON', async () => {
    makeRollbarRequestMock.mockResolvedValueOnce(mockSuccessfulVersionResponse);

    const result = await toolHandler({ version: 'v1.2.3', environment: 'production' });

    const parsedText = JSON.parse(result.content[0].text);
    expect(parsedText).toEqual(mockSuccessfulVersionResponse.result);
    expect(result.content[0].text).toBe(JSON.stringify(parsedText));
  });

  it('should not log response data anymore', async () => {
    makeRollbarRequestMock.mockResolvedValueOnce(mockSuccessfulVersionResponse);

    await toolHandler({ version: 'v1.2.3', environment: 'production' });

    expect(console.error).not.toHaveBeenCalled();
  });

  it('should construct URL with correct parameters', async () => {
    makeRollbarRequestMock.mockResolvedValueOnce(mockSuccessfulVersionResponse);

    await toolHandler({ version: 'git-sha-abc123', environment: 'development' });

    expect(makeRollbarRequestMock).toHaveBeenCalledWith(
      'https://api.rollbar.com/api/1/versions/git-sha-abc123?environment=development',
      'get-version',
      expect.objectContaining({ token: 'test-token' })
    );
  });

  it('should keep the version one path segment and the environment one query value', async () => {
    makeRollbarRequestMock.mockResolvedValueOnce(mockSuccessfulVersionResponse);

    await toolHandler({ version: '../../../metrics#', environment: 'staging&sort=x' });

    const url = makeRollbarRequestMock.mock.calls[0][0];
    expect(url).toBe(
      'https://api.rollbar.com/api/1/versions/..%2F..%2F..%2Fmetrics%23?environment=staging%26sort%3Dx'
    );
    expect(new URL(url).pathname).toBe('/api/1/versions/..%2F..%2F..%2Fmetrics%23');
    expect(new URL(url).searchParams.get('environment')).toBe('staging&sort=x');
  });

  it('should work with explicit project default', async () => {
    makeRollbarRequestMock.mockResolvedValueOnce(mockSuccessfulVersionResponse);

    await toolHandler({
      version: 'v1',
      environment: 'production',
      project: 'default',
    });

    expect(makeRollbarRequestMock).toHaveBeenCalledWith(
      'https://api.rollbar.com/api/1/versions/v1?environment=production',
      'get-version',
      expect.objectContaining({ token: 'test-token' })
    );
  });

  it('should inject project_id as a query param in account mode', async () => {
    vi.mocked(rollbarAuth.resolveAuthContext).mockResolvedValueOnce({
      token: 'acct-token',
      tokenType: 'account',
      projectId: 21,
      apiBase: 'https://api.rollbar.com/api/1',
    });
    makeRollbarRequestMock.mockResolvedValueOnce(mockSuccessfulVersionResponse);

    await toolHandler({ version: 'v1', environment: 'production', project: 'SomeProject' });

    expect(makeRollbarRequestMock).toHaveBeenCalledWith(
      'https://api.rollbar.com/api/1/versions/v1?environment=production&project_id=21',
      'get-version',
      expect.objectContaining({ token: 'acct-token' })
    );
  });
});
