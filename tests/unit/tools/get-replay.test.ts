import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import path from 'node:path';
import { tmpdir } from 'node:os';
import type { McpServer } from '@modelcontextprotocol/server';
import { mockSuccessfulReplayResponse, mockErrorResponse } from '../../fixtures/rollbar-responses.js';
import { buildReplayResourceUri } from '../../../src/resources/index.js';

const mkdirMock = vi.fn();
const writeFileMock = vi.fn();

vi.mock('../../../src/utils/api.js', () => ({
  makeRollbarRequest: vi.fn()
}));

vi.mock('node:fs/promises', () => ({
  mkdir: mkdirMock,
  writeFile: writeFileMock
}));

vi.mock('../../../src/config.js', () => ({
  HAS_ACCOUNT_TOKEN: false,
  PROJECTS: [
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
  getAccountModeInfo: vi.fn(async () => ({ active: false })),
  getUserAgent: (toolName: string) => `rollbar-mcp-server/test (tool: ${toolName})`,
}));

describe('get-replay tool', () => {
  let server: McpServer;
  let toolHandler: any;
  let makeRollbarRequestMock: any;
  let registerGetReplayTool: typeof import('../../../src/tools/get-replay.js')['registerGetReplayTool'];

  beforeEach(async () => {
    const { makeRollbarRequest } = await import('../../../src/utils/api.js');
    makeRollbarRequestMock = makeRollbarRequest as any;

    ({ registerGetReplayTool } = await import('../../../src/tools/get-replay.js'));

    server = {
      registerTool: vi.fn((name, config, handler) => {
        toolHandler = handler;
      })
    } as any;

    registerGetReplayTool(server);
  });

  afterEach(() => {
    vi.clearAllMocks();
    mkdirMock.mockReset();
    writeFileMock.mockReset();
  });

  it('should register the tool with correct parameters', () => {
    expect(server.registerTool).toHaveBeenCalledWith(
      'get-replay',
      expect.objectContaining({
        description: 'Get replay data for a specific session replay in Rollbar',
        inputSchema: expect.any(Object),
      }),
      expect.any(Function)
    );
  });

  it('should fetch replay data and return a resource link', async () => {
    makeRollbarRequestMock.mockResolvedValueOnce(mockSuccessfulReplayResponse);

    const result = await toolHandler({
      environment: 'production',
      sessionId: 'session-123',
      replayId: 'replay-456',
      delivery: 'resource'
    });

    expect(makeRollbarRequestMock).toHaveBeenCalledWith(
      'https://api.rollbar.com/api/1/environment/production/session/session-123/replay/replay-456',
      'get-replay',
      'test-token'
    );

    const expectedResourceUri = buildReplayResourceUri(
      'production',
      'session-123',
      'replay-456'
    );

    expect(result.content).toHaveLength(2);
    expect(result.content[0]).toMatchObject({
      type: 'text',
      text: expect.stringContaining(expectedResourceUri)
    });

    expect(result.content[1]).toMatchObject({
      type: 'resource_link',
      uri: expectedResourceUri,
      mimeType: 'application/json'
    });

    expect(writeFileMock).not.toHaveBeenCalled();
  });

  it('should write replay data to a file by default', async () => {
    makeRollbarRequestMock.mockResolvedValueOnce(mockSuccessfulReplayResponse);
    const dateSpy = vi.spyOn(Date, 'now').mockReturnValue(1700000000000);
    const randomSpy = vi.spyOn(Math, 'random').mockReturnValue(0.123456789);

    const result = await toolHandler({
      environment: 'production',
      sessionId: 'session-123',
      replayId: 'replay-456'
    });

    const expectedDir = path.join(tmpdir(), 'rollbar-mcp-replays');
    expect(mkdirMock).toHaveBeenCalledWith(expectedDir, { recursive: true });
    expect(writeFileMock).toHaveBeenCalledTimes(1);

    const [filePath, fileContents, encoding] = writeFileMock.mock.calls[0];
    expect(filePath.startsWith(expectedDir + path.sep)).toBe(true);
    expect(fileContents).toBe(JSON.stringify(mockSuccessfulReplayResponse.result, null, 2));
    expect(encoding).toBe('utf8');
    expect(result.content[0].text).toContain(filePath);
    expect(result.content[0].text).toContain('not automatically deleted');

    dateSpy.mockRestore();
    randomSpy.mockRestore();
  });

  it('should allow delivery to be explicitly set to file', async () => {
    makeRollbarRequestMock.mockResolvedValueOnce(mockSuccessfulReplayResponse);

    await toolHandler({
      environment: 'production',
      sessionId: 'session-XYZ',
      replayId: 'replay-ABC',
      delivery: 'file'
    });

    expect(writeFileMock).toHaveBeenCalledTimes(1);
  });

  it('should encode URL components when necessary', async () => {
    makeRollbarRequestMock.mockResolvedValueOnce(mockSuccessfulReplayResponse);

    await toolHandler({
      environment: 'prod env',
      sessionId: 'session/123',
      replayId: 'replay:456'
    });

    expect(makeRollbarRequestMock).toHaveBeenCalledWith(
      'https://api.rollbar.com/api/1/environment/prod%20env/session/session%2F123/replay/replay%3A456',
      'get-replay',
      'test-token'
    );
  });

  it('should throw when API response contains an error', async () => {
    makeRollbarRequestMock.mockResolvedValueOnce(mockErrorResponse);

    await expect(
      toolHandler({
        environment: 'production',
        sessionId: 'session-123',
        replayId: 'replay-456'
      })
    ).rejects.toThrow('Rollbar API returned error: Invalid access token');
  });

  it('should propagate underlying request errors', async () => {
    const error = new Error('Network failure');
    makeRollbarRequestMock.mockRejectedValueOnce(error);

    await expect(
      toolHandler({
        environment: 'production',
        sessionId: 'session-123',
        replayId: 'replay-456'
      })
    ).rejects.toThrow('Network failure');
  });

  it('should validate inputs via schema', () => {
    const schema = (server.registerTool as any).mock.calls[0][1].inputSchema.shape;

    expect(() => schema.environment.parse('production')).not.toThrow();
    expect(() => schema.environment.parse('')).toThrow();
    expect(() => schema.sessionId.parse('session-123')).not.toThrow();
    expect(() => schema.sessionId.parse('')).toThrow();
    expect(() => schema.replayId.parse('replay-123')).not.toThrow();
    expect(() => schema.replayId.parse('')).toThrow();
    expect(schema.project).toBeDefined();
  });

  it('should work with explicit project default', async () => {
    makeRollbarRequestMock.mockResolvedValueOnce(mockSuccessfulReplayResponse);

    await toolHandler({
      environment: 'production',
      sessionId: 'session-123',
      replayId: 'replay-456',
      project: 'default',
    });

    expect(makeRollbarRequestMock).toHaveBeenCalledWith(
      'https://api.rollbar.com/api/1/environment/production/session/session-123/replay/replay-456',
      'get-replay',
      'test-token'
    );
  });

  it('should inject project_id as a query param on the replay path in account mode', async () => {
    const { resolveAuthContext } = await import('../../../src/config.js');
    (resolveAuthContext as any).mockResolvedValueOnce({
      token: 'acct-token',
      tokenType: 'account',
      projectId: 66,
      apiBase: 'https://api.rollbar.com/api/1',
    });
    makeRollbarRequestMock.mockResolvedValueOnce(mockSuccessfulReplayResponse);

    await toolHandler({
      environment: 'production',
      sessionId: 'session-123',
      replayId: 'replay-456',
      project: 'SomeProject',
    });

    expect(makeRollbarRequestMock).toHaveBeenCalledWith(
      'https://api.rollbar.com/api/1/environment/production/session/session-123/replay/replay-456?project_id=66',
      'get-replay',
      'acct-token'
    );
  });

  it('should reject delivery=resource when multiple projects are configured', async () => {
    vi.resetModules();
    vi.doMock('../../../src/config.js', () => ({
      HAS_ACCOUNT_TOKEN: false,
      PROJECTS: [
        { name: 'backend', token: 'token-1', apiBase: 'https://api.rollbar.com/api/1' },
        { name: 'frontend', token: 'token-2', apiBase: 'https://api.rollbar.com/api/1' },
      ],
      resolveProject: vi.fn(() => ({
        name: 'backend',
        token: 'token-1',
        apiBase: 'https://api.rollbar.com/api/1',
      })),
      resolveAuthContext: vi.fn(async () => ({
        token: 'token-1',
        tokenType: 'project',
        apiBase: 'https://api.rollbar.com/api/1',
      })),
      getAccountModeInfo: vi.fn(async () => ({ active: false })),
      getUserAgent: (toolName: string) => `rollbar-mcp-server/test (tool: ${toolName})`,
    }));

    const { makeRollbarRequest } = await import('../../../src/utils/api.js');
    const localMakeRollbarRequestMock = makeRollbarRequest as any;
    localMakeRollbarRequestMock.mockResolvedValueOnce(mockSuccessfulReplayResponse);

    const { registerGetReplayTool: register } = await import('../../../src/tools/get-replay.js');
    let localToolHandler: any;
    const localServer = {
      registerTool: vi.fn((_name, _config, handler) => {
        localToolHandler = handler;
      }),
    } as any;

    register(localServer);

    await expect(
      localToolHandler({
        environment: 'production',
        sessionId: 'session-123',
        replayId: 'replay-456',
        project: 'backend',
        delivery: 'resource',
      })
    ).rejects.toThrow(
      'delivery="resource" is not supported when multiple projects are configured'
    );
  });

  it('should reject delivery=resource in account-token-only mode when the account has multiple enabled projects', async () => {
    vi.resetModules();
    // PROJECTS is empty here — this is account-token-only mode. Before the
    // fix, the guard checked PROJECTS.length > 1, which is always false in
    // this mode regardless of how many real projects the account has, so
    // this rejection never fired and a resource link that could never be
    // read was returned instead.
    vi.doMock('../../../src/config.js', () => ({
      HAS_ACCOUNT_TOKEN: true,
      PROJECTS: [],
      resolveAuthContext: vi.fn(async () => ({
        token: 'acct-token',
        tokenType: 'account',
        projectId: 1,
        apiBase: 'https://api.rollbar.com/api/1',
      })),
      getAccountModeInfo: vi.fn(async () => ({
        active: true,
        token: 'acct-token',
        apiBase: 'https://api.rollbar.com/api/1',
        enabledProjectCount: 2,
      })),
      getUserAgent: (toolName: string) => `rollbar-mcp-server/test (tool: ${toolName})`,
    }));

    const { registerGetReplayTool: register } = await import('../../../src/tools/get-replay.js');
    let localToolHandler: any;
    const localServer = {
      registerTool: vi.fn((_name, _config, handler) => {
        localToolHandler = handler;
      }),
    } as any;

    register(localServer);

    await expect(
      localToolHandler({
        environment: 'production',
        sessionId: 'session-123',
        replayId: 'replay-456',
        project: 'SomeAccountProject',
        delivery: 'resource',
      })
    ).rejects.toThrow(
      'delivery="resource" is not supported when multiple projects are configured'
    );
  });

  it('should allow delivery=resource in account-token mode when the account has exactly one enabled project', async () => {
    vi.resetModules();
    vi.doMock('../../../src/config.js', () => ({
      HAS_ACCOUNT_TOKEN: true,
      PROJECTS: [],
      resolveAuthContext: vi.fn(async () => ({
        token: 'acct-token',
        tokenType: 'account',
        projectId: 42,
        apiBase: 'https://api.rollbar.com/api/1',
      })),
      getAccountModeInfo: vi.fn(async () => ({
        active: true,
        token: 'acct-token',
        apiBase: 'https://api.rollbar.com/api/1',
        enabledProjectCount: 1,
      })),
      getUserAgent: (toolName: string) => `rollbar-mcp-server/test (tool: ${toolName})`,
    }));

    const { makeRollbarRequest } = await import('../../../src/utils/api.js');
    const localMakeRollbarRequestMock = makeRollbarRequest as any;
    localMakeRollbarRequestMock.mockResolvedValueOnce(mockSuccessfulReplayResponse);

    const { registerGetReplayTool: register } = await import('../../../src/tools/get-replay.js');
    let localToolHandler: any;
    const localServer = {
      registerTool: vi.fn((_name, _config, handler) => {
        localToolHandler = handler;
      }),
    } as any;

    register(localServer);

    const result = await localToolHandler({
      environment: 'production',
      sessionId: 'session-123',
      replayId: 'replay-456',
      delivery: 'resource',
    });

    expect(result.content[1].type).toBe('resource_link');
  });

  it('should still allow delivery=file when multiple projects are configured', async () => {
    vi.resetModules();
    vi.doMock('../../../src/config.js', () => ({
      HAS_ACCOUNT_TOKEN: false,
      PROJECTS: [
        { name: 'backend', token: 'token-1', apiBase: 'https://api.rollbar.com/api/1' },
        { name: 'frontend', token: 'token-2', apiBase: 'https://api.rollbar.com/api/1' },
      ],
      resolveProject: vi.fn(() => ({
        name: 'backend',
        token: 'token-1',
        apiBase: 'https://api.rollbar.com/api/1',
      })),
      resolveAuthContext: vi.fn(async () => ({
        token: 'token-1',
        tokenType: 'project',
        apiBase: 'https://api.rollbar.com/api/1',
      })),
      getAccountModeInfo: vi.fn(async () => ({ active: false })),
      getUserAgent: (toolName: string) => `rollbar-mcp-server/test (tool: ${toolName})`,
    }));

    const { makeRollbarRequest } = await import('../../../src/utils/api.js');
    const localMakeRollbarRequestMock = makeRollbarRequest as any;
    localMakeRollbarRequestMock.mockResolvedValueOnce(mockSuccessfulReplayResponse);

    const { registerGetReplayTool: register } = await import('../../../src/tools/get-replay.js');
    let localToolHandler: any;
    const localServer = {
      registerTool: vi.fn((_name, _config, handler) => {
        localToolHandler = handler;
      }),
    } as any;

    register(localServer);

    await localToolHandler({
      environment: 'production',
      sessionId: 'session-123',
      replayId: 'replay-456',
      project: 'backend',
      delivery: 'file',
    });

    expect(writeFileMock).toHaveBeenCalledTimes(1);
  });
});
