import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

describe('api utilities', () => {
  let fetchMock: any;
  let makeRollbarRequest: any;

  beforeEach(async () => {
    fetchMock = vi.fn();
    global.fetch = fetchMock;
    
    // Reset modules and setup mocks before each test
    vi.resetModules();
    
    // Mock config module with test values
    vi.doMock('../../../src/config.js', () => ({
      getUserAgent: (toolName: string) => `test-user-agent (tool: ${toolName})`
    }));
    
    // Import the function after mocking
    const apiModule = await import('../../../src/utils/api.js');
    makeRollbarRequest = apiModule.makeRollbarRequest;
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  describe('makeRollbarRequest', () => {
    const testUrl = 'https://api.rollbar.com/test';
    const access = { token: 'test-token', tokenType: 'project' as const };

    it('should make successful API request with correct headers', async () => {
      const mockResponse = { data: 'test' };
      fetchMock.mockResolvedValueOnce({
        ok: true,
        json: vi.fn().mockResolvedValueOnce(mockResponse)
      });

      const result = await makeRollbarRequest(testUrl, 'test-tool', access);

      expect(fetchMock).toHaveBeenCalledWith(testUrl, {
        signal: expect.any(AbortSignal),
        headers: {
          'User-Agent': 'test-user-agent (tool: test-tool)',
          'X-Rollbar-Access-Token': 'test-token',
          'Accept': 'application/json'
        }
      });
      expect(result).toEqual(mockResponse);
    });

    it('should handle HTTP 401 error response', async () => {
      fetchMock.mockResolvedValueOnce({
        ok: false,
        status: 401,
        statusText: 'Unauthorized',
        text: vi.fn().mockResolvedValueOnce('')
      });

      await expect(makeRollbarRequest(testUrl, 'test-tool', access)).rejects.toThrow('Rollbar API error: 401 Unauthorized');
    });

    it('should handle HTTP 403 error response', async () => {
      fetchMock.mockResolvedValueOnce({
        ok: false,
        status: 403,
        statusText: 'Forbidden',
        text: vi.fn().mockResolvedValueOnce('')
      });

      await expect(makeRollbarRequest(testUrl, 'test-tool', access)).rejects.toThrow('Rollbar API error: 403 Forbidden');
    });

    it('should handle HTTP 404 error response', async () => {
      fetchMock.mockResolvedValueOnce({
        ok: false,
        status: 404,
        statusText: 'Not Found',
        text: vi.fn().mockResolvedValueOnce('')
      });

      await expect(makeRollbarRequest(testUrl, 'test-tool', access)).rejects.toThrow('Rollbar API error: 404 Not Found');
    });

    it('should handle HTTP 500 error response', async () => {
      fetchMock.mockResolvedValueOnce({
        ok: false,
        status: 500,
        statusText: 'Internal Server Error',
        text: vi.fn().mockResolvedValueOnce('')
      });

      await expect(makeRollbarRequest(testUrl, 'test-tool', access)).rejects.toThrow('Rollbar API error: 500 Internal Server Error');
    });

    it('should handle network failure', async () => {
      fetchMock.mockRejectedValueOnce(new Error('Network error'));

      await expect(makeRollbarRequest(testUrl, 'test-tool', access)).rejects.toThrow('Network error');
    });

    it('should handle JSON parsing errors', async () => {
      fetchMock.mockResolvedValueOnce({
        ok: true,
        json: vi.fn().mockRejectedValueOnce(new Error('Invalid JSON'))
      });

      await expect(makeRollbarRequest(testUrl, 'test-tool', access)).rejects.toThrow('Invalid JSON');
    });

    it('should properly type the response', async () => {
      interface TestResponse {
        id: number;
        name: string;
      }

      const mockResponse: TestResponse = { id: 1, name: 'test' };
      fetchMock.mockResolvedValueOnce({
        ok: true,
        json: vi.fn().mockResolvedValueOnce(mockResponse)
      });

      const result = await makeRollbarRequest<TestResponse>(testUrl, 'test-tool', access);

      expect(result).toEqual(mockResponse);
      expect(result?.id).toBe(1);
      expect(result?.name).toBe('test');
    });

    it('should extract error message from JSON response', async () => {
      fetchMock.mockResolvedValueOnce({
        ok: false,
        status: 400,
        statusText: 'Bad Request',
        text: vi.fn().mockResolvedValueOnce('{"message": "Custom error message"}')
      });

      await expect(makeRollbarRequest(testUrl, 'test-tool', access)).rejects.toThrow('Rollbar API error: Custom error message');
    });

    it('should include short text in error when not JSON', async () => {
      fetchMock.mockResolvedValueOnce({
        ok: false,
        status: 400,
        statusText: 'Bad Request',
        text: vi.fn().mockResolvedValueOnce('Short error text')
      });

      await expect(makeRollbarRequest(testUrl, 'test-tool', access)).rejects.toThrow('Rollbar API error: 400 Bad Request - Short error text');
    });
    it('should include tool name in user agent string', async () => {
      const mockResponse = { data: 'test' };
      fetchMock.mockResolvedValueOnce({
        ok: true,
        json: vi.fn().mockResolvedValueOnce(mockResponse)
      });

      await makeRollbarRequest(testUrl, 'get-item-details', access);

      expect(fetchMock).toHaveBeenCalledWith(testUrl, {
        signal: expect.any(AbortSignal),
        headers: {
          'User-Agent': 'test-user-agent (tool: get-item-details)',
          'X-Rollbar-Access-Token': 'test-token',
          'Accept': 'application/json'
        }
      });
    });

    it('should handle different tool names in user agent', async () => {
      const mockResponse = { data: 'test' };
      fetchMock.mockResolvedValue({
        ok: true,
        json: vi.fn().mockResolvedValue(mockResponse)
      });

      await makeRollbarRequest(testUrl, 'list-items', access);
      expect(fetchMock).toHaveBeenLastCalledWith(testUrl, {
        signal: expect.any(AbortSignal),
        headers: {
          'User-Agent': 'test-user-agent (tool: list-items)',
          'X-Rollbar-Access-Token': 'test-token',
          'Accept': 'application/json'
        }
      });

      await makeRollbarRequest(testUrl, 'update-item', access);
      expect(fetchMock).toHaveBeenLastCalledWith(testUrl, {
        signal: expect.any(AbortSignal),
        headers: {
          'User-Agent': 'test-user-agent (tool: update-item)',
          'X-Rollbar-Access-Token': 'test-token',
          'Accept': 'application/json'
        }
      });
    });

    describe('actionable 401/403 error hints', () => {
      it('adds an invalid/expired token hint on 401', async () => {
        fetchMock.mockResolvedValueOnce({
          ok: false,
          status: 401,
          statusText: 'Unauthorized',
          text: vi.fn().mockResolvedValueOnce('')
        });

        await expect(makeRollbarRequest(testUrl, 'get-deployments', access))
          .rejects.toThrow(/invalid or expired/);
      });

      it('adds an account-token-required hint on 403 against GET /projects', async () => {
        fetchMock.mockResolvedValueOnce({
          ok: false,
          status: 403,
          statusText: 'Forbidden',
          text: vi.fn().mockResolvedValueOnce('')
        });

        await expect(
          makeRollbarRequest('https://api.rollbar.com/api/1/projects', 'list-projects', access)
        ).rejects.toThrow(/requires an account or user token/);
      });

      it('adds an update-item-specific write-scope hint on 403 for update-item', async () => {
        fetchMock.mockResolvedValueOnce({
          ok: false,
          status: 403,
          statusText: 'Forbidden',
          text: vi.fn().mockResolvedValueOnce('')
        });

        await expect(
          makeRollbarRequest('https://api.rollbar.com/api/1/item/123', 'update-item', access)
        ).rejects.toThrow(/write scope/);
      });

      it.each(['occurrences', 'traces'])('adds a Metrics API plan hint on 403 for get-metrics on %s', async (table) => {
        fetchMock.mockResolvedValueOnce({
          ok: false,
          status: 403,
          statusText: 'Forbidden',
          text: vi.fn().mockResolvedValueOnce('')
        });

        await expect(
          makeRollbarRequest(`https://api.rollbar.com/api/1/metrics/${table}`, 'get-metrics', access)
        ).rejects.toThrow(/Advanced package/);
      });

      it('adds a generic insufficient-privileges hint on 403 for other tools', async () => {
        fetchMock.mockResolvedValueOnce({
          ok: false,
          status: 403,
          statusText: 'Forbidden',
          text: vi.fn().mockResolvedValueOnce('')
        });

        await expect(
          makeRollbarRequest('https://api.rollbar.com/api/1/deploys', 'get-deployments', access)
        ).rejects.toThrow(/sufficient privileges/);
      });

      // A hosted server's caller doesn't configure tokens: it's told what the
      // token needs, not where to set one.
      it.each([
        [401, 'get-deployments', 'project', /^.*\(Rollbar refused the access token\.\)$/],
        [403, 'list-projects', 'account', /requires an account or user token/],
        [403, 'get-agent-task-status', 'user', /Reading agent tasks requires a personal account token/],
        [403, 'send-resolve-feedback', 'user', /Sending Resolve feedback requires/],
        [403, 'start-rca', 'user', /Starting agent tasks requires/],
        [403, 'post-item-comment', 'user', /Posting requires/],
        [401, 'get-deployments', 'oauth', /Authorize this MCP client with Rollbar again/],
        [403, 'get-deployments', 'oauth', /account chosen when authorizing/],
      ] as const)('gives a hosted %i from %s with a %s token no setup advice', async (status, tool, tokenType, hint) => {
        fetchMock.mockResolvedValueOnce({
          ok: false,
          status,
          statusText: status === 401 ? 'Unauthorized' : 'Forbidden',
          text: vi.fn().mockResolvedValueOnce('')
        });
        const url = tool === 'list-projects' ? 'https://api.rollbar.com/api/1/projects' : testUrl;

        const error = await makeRollbarRequest(url, tool, {
          token: 'test-token',
          tokenType,
          hosted: true,
        }).catch((caught: Error) => caught);

        expect(error.message).toMatch(hint);
        expect(error.message).not.toMatch(/Configure|ROLLBAR_|rollbar-mcp\.json|Log in/);
      });

      it('keeps the setup advice for a local server', async () => {
        fetchMock.mockResolvedValueOnce({
          ok: false,
          status: 403,
          statusText: 'Forbidden',
          text: vi.fn().mockResolvedValueOnce('')
        });

        await expect(
          makeRollbarRequest(testUrl, 'post-item-comment', { token: 'test-token', tokenType: 'user' })
        ).rejects.toThrow(
          'Posting requires a user-scoped account token with read and write scope and comment permission on the selected project. Configure userToken / ROLLBAR_USER_ACCESS_TOKEN; project and account-wide tokens cannot post comments.'
        );
      });

      it('does not add a hint for non-auth error statuses', async () => {
        fetchMock.mockResolvedValueOnce({
          ok: false,
          status: 404,
          statusText: 'Not Found',
          text: vi.fn().mockResolvedValueOnce('')
        });

        await expect(makeRollbarRequest(testUrl, 'get-deployments', access))
          .rejects.toThrow('Rollbar API error: 404 Not Found');
      });
    });
  });
});
