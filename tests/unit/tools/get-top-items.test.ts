import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { McpServer } from '@modelcontextprotocol/server';
import { registerGetTopItemsTool } from '../../../src/tools/get-top-items.js';
import type { RollbarAuth } from '../../../src/auth.js';
import { mockSuccessfulTopItemsResponse, mockErrorResponse } from '../../fixtures/rollbar-responses.js';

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

describe('get-top-items tool', () => {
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
    
    registerGetTopItemsTool(server, rollbarAuth);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('should register the tool with correct parameters', () => {
    expect(server.registerTool).toHaveBeenCalledWith(
      'get-top-items',
      expect.objectContaining({
        description: 'Get list of top items in the Rollbar project',
        inputSchema: expect.objectContaining({
          shape: expect.objectContaining({
            environment: expect.any(Object),
            project: expect.any(Object),
          }),
        }),
      }),
      expect.any(Function)
    );
  });

  it('should handle successful API response', async () => {
    makeRollbarRequestMock.mockResolvedValueOnce(mockSuccessfulTopItemsResponse);

    const result = await toolHandler({ environment: 'staging' });

    expect(makeRollbarRequestMock).toHaveBeenCalledWith(
      'https://api.rollbar.com/api/1/reports/top_active_items?hours=24&environments=staging&sort=occurrences',
      'get-top-items',
      expect.objectContaining({ token: 'test-token' })
    );
    expect(result.content[0].type).toBe('text');
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.id).toBe(1);
    expect(parsed.title).toBe('Top Error');
  });

  it('should use default environment parameter', async () => {
    makeRollbarRequestMock.mockResolvedValueOnce(mockSuccessfulTopItemsResponse);

    const result = await toolHandler({ environment: 'production' });

    expect(makeRollbarRequestMock).toHaveBeenCalledWith(
      'https://api.rollbar.com/api/1/reports/top_active_items?hours=24&environments=production&sort=occurrences',
      'get-top-items',
      expect.objectContaining({ token: 'test-token' })
    );
  });

  it('should handle API error response (err !== 0)', async () => {
    makeRollbarRequestMock.mockResolvedValueOnce(mockErrorResponse);

    await expect(toolHandler({ environment: 'production' })).rejects.toThrow('Rollbar API returned error: Invalid access token');
  });

  it('should handle null/undefined response', async () => {
    makeRollbarRequestMock.mockResolvedValueOnce(null);

    await expect(toolHandler({ environment: 'production' })).rejects.toThrow();
  });

  it('should handle exceptions during API call', async () => {
    const error = new Error('Network error');
    makeRollbarRequestMock.mockRejectedValueOnce(error);

    await expect(toolHandler({ environment: 'production' })).rejects.toThrow('Network error');
  });

  it('should handle non-Error exceptions', async () => {
    makeRollbarRequestMock.mockRejectedValueOnce('String error');

    await expect(toolHandler({ environment: 'production' })).rejects.toThrow('String error');
  });

  it('should validate environment parameter with Zod schema', () => {
    const schemaCall = (server.registerTool as any).mock.calls[0];
    const schema = schemaCall[1].inputSchema.shape;
    
    // Test coercion and default value
    expect(schema.environment.parse('staging')).toBe('staging');
    expect(schema.environment.parse(123)).toBe('123'); // coerce to string
    expect(schema.environment.parse(undefined)).toBe('production'); // default value
    expect(schema.environment.parse(null)).toBe('null'); // coerce null to string
  });

  it('should format response as compact JSON', async () => {
    makeRollbarRequestMock.mockResolvedValueOnce(mockSuccessfulTopItemsResponse);

    const result = await toolHandler({ environment: 'production' });

    const parsedText = JSON.parse(result.content[0].text);
    expect(parsedText).toEqual(mockSuccessfulTopItemsResponse.result);
    expect(result.content[0].text).toBe(JSON.stringify(parsedText));
  });

  it('should not log response data anymore', async () => {
    makeRollbarRequestMock.mockResolvedValueOnce(mockSuccessfulTopItemsResponse);

    await toolHandler({ environment: 'production' });

    expect(console.error).not.toHaveBeenCalled();
  });

  it('should construct URL with correct parameters', async () => {
    makeRollbarRequestMock.mockResolvedValueOnce(mockSuccessfulTopItemsResponse);

    await toolHandler({ environment: 'development' });

    expect(makeRollbarRequestMock).toHaveBeenCalledWith(
      'https://api.rollbar.com/api/1/reports/top_active_items?hours=24&environments=development&sort=occurrences',
      'get-top-items',
      expect.objectContaining({ token: 'test-token' })
    );
  });

  it('should keep the environment one query value', async () => {
    makeRollbarRequestMock.mockResolvedValueOnce(mockSuccessfulTopItemsResponse);

    await toolHandler({ environment: 'staging&sort=x#' });

    const url = new URL(makeRollbarRequestMock.mock.calls[0][0]);
    expect(url.pathname).toBe('/api/1/reports/top_active_items');
    expect(url.searchParams.getAll('environments')).toEqual(['staging&sort=x#']);
    expect(url.searchParams.getAll('sort')).toEqual(['occurrences']);
  });

  it('should work with explicit project default', async () => {
    makeRollbarRequestMock.mockResolvedValueOnce(mockSuccessfulTopItemsResponse);

    await toolHandler({ environment: 'production', project: 'default' });

    expect(makeRollbarRequestMock).toHaveBeenCalledWith(
      'https://api.rollbar.com/api/1/reports/top_active_items?hours=24&environments=production&sort=occurrences',
      'get-top-items',
      expect.objectContaining({ token: 'test-token' })
    );
  });

  it('should inject project_id as a query param in account mode', async () => {
    vi.mocked(rollbarAuth.resolveAuthContext).mockResolvedValueOnce({
      token: 'acct-token',
      tokenType: 'account',
      projectId: 88,
      apiBase: 'https://api.rollbar.com/api/1',
    });
    makeRollbarRequestMock.mockResolvedValueOnce(mockSuccessfulTopItemsResponse);

    await toolHandler({ environment: 'production', project: 'SomeProject' });

    expect(makeRollbarRequestMock).toHaveBeenCalledWith(
      'https://api.rollbar.com/api/1/reports/top_active_items?hours=24&environments=production&sort=occurrences&project_id=88',
      'get-top-items',
      expect.objectContaining({ token: 'acct-token' })
    );
  });
});
