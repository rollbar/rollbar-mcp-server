import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ResourceTemplate } from '@modelcontextprotocol/server';
import type { McpServer } from '@modelcontextprotocol/server';
import { mockSuccessfulReplayResponse } from '../../fixtures/rollbar-responses.js';
// The fakes use RollbarAuth's own several-projects check, over their mocked
// account mode and projects.
import { RollbarAuth } from '../../../src/auth.js';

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
  getAccountModeInfo: vi.fn(async () => ({ active: false })),
  reachesSeveralProjects: RollbarAuth.prototype.reachesSeveralProjects,
} as unknown as RollbarAuth;

let makeRollbarRequestMock: any;
let replayModule: Awaited<
  typeof import('../../../src/resources/replay-resource.js')
>;

beforeAll(async () => {
  replayModule = await import('../../../src/resources/replay-resource.js');
});

describe('replay resource registration', () => {
  let server: McpServer;
  let resourceSpy: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    const { makeRollbarRequest } = await import('../../../src/utils/api.js');
    makeRollbarRequestMock = makeRollbarRequest as any;
    resourceSpy = vi.fn();
    server = {
      registerResource: resourceSpy
    } as any;
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('registers its templates only once per server: links with and without a project', () => {
    replayModule.registerReplayResource(server, rollbarAuth);
    replayModule.registerReplayResource(server, rollbarAuth);

    expect(resourceSpy).toHaveBeenCalledTimes(2);
    const templates = resourceSpy.mock.calls.map(
      (call) => call[1] as ResourceTemplate,
    );
    for (const template of templates) {
      expect(template).toBeInstanceOf(ResourceTemplate);
    }
    expect(templates.map((template) => template.uriTemplate.toString())).toEqual([
      'rollbar://replay/{environment}/{sessionId}/{replayId}',
      'rollbar://replay/{project}/{environment}/{sessionId}/{replayId}',
    ]);
  });

  it('exposes helper to build replay resource URIs', () => {
    const uri = replayModule.buildReplayResourceUri(
      'production',
      'session/sub',
      'replay id'
    );
    expect(uri).toBe('rollbar://replay/production/session%2Fsub/replay%20id');
  });

  it('names the project in the link when there is one', () => {
    const uri = replayModule.buildReplayResourceUri(
      'production',
      'session-1',
      'replay-1',
      'My App/web'
    );
    expect(uri).toBe('rollbar://replay/My%20App%2Fweb/production/session-1/replay-1');
  });
});

describe('read replay resource handler', () => {
  const environment = 'production';
  const sessionId = 'session-123';
  const replayId = 'replay-456';
  let replayUri: string;
  let readCallback: any;
  let server: McpServer;
  let resourceSpy: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    const { makeRollbarRequest } = await import('../../../src/utils/api.js');
    makeRollbarRequestMock = makeRollbarRequest as any;
    makeRollbarRequestMock.mockResolvedValue({
      err: 0,
      result: mockSuccessfulReplayResponse.result
    } as any);

    resourceSpy = vi.fn(
      (
        _name: string,
        _template: ResourceTemplate,
        _metadata: unknown,
        handler: any
      ) => {
        readCallback = handler;
      }
    );

    server = { registerResource: resourceSpy } as any;
    replayModule.registerReplayResource(server, rollbarAuth);

    replayUri = replayModule.buildReplayResourceUri(
      environment,
      sessionId,
      replayId
    );
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('fetches replay data from the API when cache is cold', async () => {
    const uri = new URL(replayUri);

    const result = await readCallback(uri, {
      environment,
      sessionId,
      replayId
    });

    expect(makeRollbarRequestMock).toHaveBeenCalledTimes(1);
    expect(result.contents[0].uri).toBe(uri.toString());
    expect(result.contents[0].mimeType).toBe('application/json');
  });

  const testAccess = {
    token: 'test-token',
    tokenType: 'project' as const,
    apiBase: 'https://api.rollbar.com/api/1',
  };

  it('returns cached data without calling API again', async () => {
    const uri = new URL(replayUri);

    replayModule.cacheReplayData(replayUri, testAccess, { cached: true });

    const result = await readCallback(uri, {
      environment,
      sessionId,
      replayId
    });

    expect(makeRollbarRequestMock).not.toHaveBeenCalled();
    expect(result.contents[0].text).toBe(JSON.stringify({ cached: true }));
  });

  it('drops expired replays when another is cached, even ones never read again', () => {
    vi.useFakeTimers();
    try {
      replayModule.cacheReplayData(
        'rollbar://replay/production/s/old',
        { ...testAccess, token: 'replaced-token' },
        { old: true },
      );
      vi.advanceTimersByTime(5 * 60 * 1000 + 1);

      replayModule.cacheReplayData(replayUri, testAccess, { fresh: true });

      // Everything cached before, by this test or others, has expired.
      expect(replayModule.__replayCacheSizeForTests()).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("never serves a replay cached for another caller's token", async () => {
    // A replay no other test has cached.
    const otherReplayId = 'replay-for-another-caller';
    const otherUri = replayModule.buildReplayResourceUri(
      environment,
      sessionId,
      otherReplayId
    );
    replayModule.cacheReplayData(
      otherUri,
      { ...testAccess, token: 'someone-elses-token' },
      { cached: true },
    );

    const result = await readCallback(new URL(otherUri), {
      environment,
      sessionId,
      replayId: otherReplayId
    });

    expect(makeRollbarRequestMock).toHaveBeenCalledTimes(1);
    expect(result.contents[0].text).not.toBe(JSON.stringify({ cached: true }));
  });

  it('fetches on every read, and keeps nothing, when hosted', async () => {
    const hostedServer = { registerResource: resourceSpy } as any;
    replayModule.registerReplayResource(hostedServer, rollbarAuth, {
      cache: false,
    });
    const uri = new URL(replayUri);
    replayModule.cacheReplayData(replayUri, testAccess, { cached: true });

    await readCallback(uri, { environment, sessionId, replayId });
    await readCallback(uri, { environment, sessionId, replayId });

    expect(makeRollbarRequestMock).toHaveBeenCalledTimes(2);
  });

  it('throws for invalid URIs', async () => {
    const uri = new URL(replayUri);

    await expect(
      readCallback(uri, {
        environment: '',
        sessionId,
        replayId
      })
    ).rejects.toThrow('Invalid replay resource URI');
  });

  it('throws when projects.length > 1 with message to use get-replay tool', async () => {
    vi.resetModules();
    const localRollbarAuth = {
      hasAccountToken: false,
      projects: [
        { name: 'backend', token: 't1', apiBase: 'https://api.rollbar.com/api/1' },
        { name: 'frontend', token: 't2', apiBase: 'https://api.rollbar.com/api/1' },
      ],
      resolveProject: vi.fn(),
      resolveAuthContext: vi.fn(),
      getAccountModeInfo: vi.fn(async () => ({ active: false })),
      reachesSeveralProjects: RollbarAuth.prototype.reachesSeveralProjects,
    } as unknown as RollbarAuth;
    const replayMod = await import('../../../src/resources/replay-resource.js');
    let multiProjectReadCallback: typeof readCallback;
    const resourceSpy2 = vi.fn((_n: string, _t: unknown, _m: unknown, handler: unknown) => {
      multiProjectReadCallback = handler as typeof readCallback;
    });
    const server2 = { registerResource: resourceSpy2 } as any;
    replayMod.registerReplayResource(server2, localRollbarAuth);

    const uri = new URL(replayUri);
    await expect(
      multiProjectReadCallback!(uri, { environment, sessionId, replayId })
    ).rejects.toThrow(
      "This replay link doesn't name a project, and there are several"
    );
    await expect(
      multiProjectReadCallback!(uri, { environment, sessionId, replayId })
    ).rejects.toThrow('get-replay tool');
  });

  it('rejects direct replay resource access in a hybrid config (account token + explicit project tokens) when the combined addressable project count exceeds one', async () => {
    vi.resetModules();
    // Hybrid config: an account token that alone resolves to a single
    // enabled project, plus two explicit project-token entries. Before the
    // fix, the guard only counted accountMode.enabledProjectCount (1) and
    // ignored projects entirely, so `1 > 1` was false and this incorrectly
    // fell through to resolveAuthContext(undefined) -- which, per its own
    // precedence rules, has no way to know which of the 3 addressable
    // projects the request meant. The guard must count projects.length
    // toward the total so this case is rejected up front instead.
    const localRollbarAuth = {
      hasAccountToken: true,
      projects: [
        { name: 'backend', token: 't1', apiBase: 'https://api.rollbar.com/api/1' },
        { name: 'frontend', token: 't2', apiBase: 'https://api.rollbar.com/api/1' },
      ],
      resolveProject: vi.fn(),
      resolveAuthContext: vi.fn(),
      getAccountModeInfo: vi.fn(async () => ({
        active: true,
        access: {
          token: 'acct-token',
          tokenType: 'account',
          apiBase: 'https://api.rollbar.com/api/1',
        },
        enabledProjectCount: 1,
      })),
      reachesSeveralProjects: RollbarAuth.prototype.reachesSeveralProjects,
    } as unknown as RollbarAuth;

    const replayMod = await import('../../../src/resources/replay-resource.js');
    let hybridReadCallback: typeof readCallback;
    const resourceSpy3 = vi.fn((_n: string, _t: unknown, _m: unknown, handler: unknown) => {
      hybridReadCallback = handler as typeof readCallback;
    });
    const server3 = { registerResource: resourceSpy3 } as any;
    replayMod.registerReplayResource(server3, localRollbarAuth);

    const uri = new URL(replayUri);
    await expect(
      hybridReadCallback!(uri, { environment, sessionId, replayId })
    ).rejects.toThrow(
      "This replay link doesn't name a project, and there are several"
    );
  });

  it('allows direct replay resource access in pure account mode with exactly one enabled project and no explicit project tokens, and injects project_id', async () => {
    vi.resetModules();
    const localRollbarAuth = {
      hasAccountToken: true,
      projects: [],
      resolveProject: vi.fn(),
      resolveAuthContext: vi.fn(async () => ({
        token: 'acct-token',
        tokenType: 'account',
        projectId: 9,
        apiBase: 'https://api.rollbar.com/api/1',
      })),
      getAccountModeInfo: vi.fn(async () => ({
        active: true,
        access: {
          token: 'acct-token',
          tokenType: 'account',
          apiBase: 'https://api.rollbar.com/api/1',
        },
        enabledProjectCount: 1,
      })),
      reachesSeveralProjects: RollbarAuth.prototype.reachesSeveralProjects,
    } as unknown as RollbarAuth;

    const { makeRollbarRequest } = await import('../../../src/utils/api.js');
    const localMakeRollbarRequestMock = makeRollbarRequest as any;
    localMakeRollbarRequestMock.mockResolvedValue({
      err: 0,
      result: mockSuccessfulReplayResponse.result,
    });

    const replayMod = await import('../../../src/resources/replay-resource.js');
    let accountModeReadCallback: typeof readCallback;
    const resourceSpyAccountOnly = vi.fn((_n: string, _t: unknown, _m: unknown, handler: unknown) => {
      accountModeReadCallback = handler as typeof readCallback;
    });
    const serverAccountOnly = { registerResource: resourceSpyAccountOnly } as any;
    replayMod.registerReplayResource(serverAccountOnly, localRollbarAuth);

    const uri = new URL(replayUri);
    await accountModeReadCallback!(uri, { environment, sessionId, replayId });

    expect(localMakeRollbarRequestMock).toHaveBeenCalledWith(
      `https://api.rollbar.com/api/1/environment/${environment}/session/${sessionId}/replay/${replayId}?project_id=9`,
      'get-replay',
      expect.objectContaining({ token: 'acct-token' })
    );
  });

  it('propagates a clear error (does not silently proceed unresolved) when account mode has multiple projects and resolveAuthContext cannot pick one', async () => {
    vi.resetModules();
    const localRollbarAuth = {
      hasAccountToken: false,
      projects: [],
      resolveProject: vi.fn(),
      // Mirrors what the real resolveAuthContext()/resolveProjectId() do when
      // an account token has 2+ enabled projects and no `project` was given:
      // they throw rather than resolving a projectId. The read-resource
      // handler must let that propagate as an error, not fall through to an
      // unscoped/broken account-mode request.
      resolveAuthContext: vi.fn(async () => {
        throw new Error(
          'Multiple projects available on this account token. Specify a project. Available: backend, frontend'
        );
      }),
      getAccountModeInfo: vi.fn(async () => ({
        active: true,
        access: {
          token: 'acct-token',
          tokenType: 'account',
          apiBase: 'https://api.rollbar.com/api/1',
        },
      })),
      reachesSeveralProjects: RollbarAuth.prototype.reachesSeveralProjects,
    } as unknown as RollbarAuth;

    const { makeRollbarRequest } = await import('../../../src/utils/api.js');
    const localMakeRollbarRequestMock = makeRollbarRequest as any;

    const replayMod = await import('../../../src/resources/replay-resource.js');
    let noProjectReadCallback: typeof readCallback;
    const resourceSpy4 = vi.fn((_n: string, _t: unknown, _m: unknown, handler: unknown) => {
      noProjectReadCallback = handler as typeof readCallback;
    });
    const server4 = { registerResource: resourceSpy4 } as any;
    replayMod.registerReplayResource(server4, localRollbarAuth);

    const uri = new URL(replayUri);
    await expect(
      noProjectReadCallback!(uri, { environment, sessionId, replayId })
    ).rejects.toThrow('Multiple projects available on this account token');

    // The request must never have been made without a resolved project.
    expect(localMakeRollbarRequestMock).not.toHaveBeenCalled();
  });

  it('rejects direct resource access up front (before calling resolveAuthContext) when account mode has multiple enabled projects', async () => {
    vi.resetModules();
    // projects is empty (account-token-only mode). Before the fix, this
    // guard checked `projects.length > 1 && !accountMode.active`, which is
    // always false here regardless of enabledProjectCount, so the guard
    // never fired and execution fell through to resolveAuthContext(undefined)
    // instead of failing with this resource's own clear error message.
    const resolveAuthContextMock = vi.fn();
    const localRollbarAuth = {
      hasAccountToken: true,
      projects: [],
      resolveAuthContext: resolveAuthContextMock,
      getAccountModeInfo: vi.fn(async () => ({
        active: true,
        access: {
          token: 'acct-token',
          tokenType: 'account',
          apiBase: 'https://api.rollbar.com/api/1',
        },
        enabledProjectCount: 2,
      })),
      reachesSeveralProjects: RollbarAuth.prototype.reachesSeveralProjects,
    } as unknown as RollbarAuth;

    const { makeRollbarRequest } = await import('../../../src/utils/api.js');
    const localMakeRollbarRequestMock = makeRollbarRequest as any;

    const replayMod = await import('../../../src/resources/replay-resource.js');
    let guardReadCallback: typeof readCallback;
    const resourceSpy5 = vi.fn((_n: string, _t: unknown, _m: unknown, handler: unknown) => {
      guardReadCallback = handler as typeof readCallback;
    });
    const server5 = { registerResource: resourceSpy5 } as any;
    replayMod.registerReplayResource(server5, localRollbarAuth);

    const uri = new URL(replayUri);
    await expect(
      guardReadCallback!(uri, { environment, sessionId, replayId })
    ).rejects.toThrow(
      "This replay link doesn't name a project, and there are several"
    );

    expect(resolveAuthContextMock).not.toHaveBeenCalled();
    expect(localMakeRollbarRequestMock).not.toHaveBeenCalled();
  });

  it('reads a link that names its project, with several projects to choose from', async () => {
    const resolveAuthContextMock = vi.fn(async () => ({
      token: 'acct-token',
      tokenType: 'account',
      projectId: 2,
      apiBase: 'https://api.rollbar.com/api/1',
    }));
    const localRollbarAuth = {
      hasAccountToken: true,
      projects: [],
      resolveAuthContext: resolveAuthContextMock,
      getAccountModeInfo: vi.fn(async () => ({
        active: true,
        access: {
          token: 'acct-token',
          tokenType: 'account',
          apiBase: 'https://api.rollbar.com/api/1',
        },
        enabledProjectCount: 2,
      })),
      reachesSeveralProjects: RollbarAuth.prototype.reachesSeveralProjects,
    } as unknown as RollbarAuth;
    let projectReadCallback: typeof readCallback;
    const projectServer = {
      registerResource: vi.fn((_n: string, _t: unknown, _m: unknown, handler: unknown) => {
        projectReadCallback = handler as typeof readCallback;
      }),
    } as any;
    replayModule.registerReplayResource(projectServer, localRollbarAuth, {
      cache: false,
    });

    const uri = new URL(
      replayModule.buildReplayResourceUri(environment, sessionId, replayId, 'My App')
    );
    const result = await projectReadCallback!(uri, {
      project: 'My%20App',
      environment,
      sessionId,
      replayId,
    });

    expect(resolveAuthContextMock).toHaveBeenCalledWith('My App');
    expect(makeRollbarRequestMock).toHaveBeenCalledWith(
      `https://api.rollbar.com/api/1/environment/${environment}/session/${sessionId}/replay/${replayId}?project_id=2`,
      'get-replay',
      expect.objectContaining({ token: 'acct-token' })
    );
    expect(result.contents[0].uri).toBe(uri.toString());
  });
});
