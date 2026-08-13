/**
 * Thin REST client for DEXUN AdWhiz's /api/v1/* surface. The MCP
 * server's tool handlers call into this. All requests carry the
 * user's `dxk_live_*` / `dxk_test_*` Bearer token from the
 * ADWHIZ_API_KEY env, set by the user in their Claude Desktop /
 * Cursor MCP config.
 *
 * Single retry on transient 5xx — anything else surfaces as an
 * error string the tool handler turns into a user-visible message.
 */

const DEFAULT_BASE_URL = 'https://app.7275.com';

export class AdwhizClient {
  constructor({ apiKey, baseUrl } = {}) {
    this.apiKey = apiKey || process.env.ADWHIZ_API_KEY;
    this.baseUrl =
      baseUrl || process.env.ADWHIZ_BASE_URL || DEFAULT_BASE_URL;
    if (!this.apiKey) {
      throw new Error(
        'ADWHIZ_API_KEY not set. Generate one at https://app.7275.com/settings#api-keys and add it to your MCP server config.',
      );
    }
  }

  /**
   * GET /api/v1/{path}. Adds Bearer auth header + standard accept
   * + retries one transient 5xx.
   */
  async get(path, opts = {}) {
    const url = `${this.baseUrl}/api/v1${path.startsWith('/') ? path : `/${path}`}`;
    let lastErr;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await fetch(url, {
          headers: {
            Authorization: `Bearer ${this.apiKey}`,
            Accept: 'application/json',
            'User-Agent': 'adwhiz-mcp/0.1',
            ...(opts.headers || {}),
          },
        });
        if (res.status === 401) {
          throw new Error(
            'Unauthorized — your API key is invalid or revoked. Generate a new one at https://app.7275.com/settings#api-keys',
          );
        }
        if (res.status === 429) {
          const reset = res.headers.get('X-RateLimit-Reset');
          throw new Error(
            `Rate limited. Try again after ${reset ?? 'a minute'}.`,
          );
        }
        if (res.status >= 500) {
          // Retry once on 5xx — server hiccup, not a permanent fault.
          if (attempt === 0) {
            await sleep(500);
            continue;
          }
          throw new Error(`Server error ${res.status} from ${url}`);
        }
        if (!res.ok) {
          const text = await res.text().catch(() => '');
          throw new Error(
            `Request failed ${res.status}: ${text.slice(0, 200)}`,
          );
        }
        return await res.json();
      } catch (err) {
        lastErr = err;
        // Network-level fetch failures (DNS / TCP) also get one retry.
        if (
          attempt === 0 &&
          err instanceof Error &&
          /fetch failed|ECONN|ETIMEDOUT/.test(err.message)
        ) {
          await sleep(500);
          continue;
        }
        throw err;
      }
    }
    throw lastErr;
  }

  // ============== Convenience wrappers ==============
  //
  // Each method maps to one /api/v1 endpoint. Shapes are passed
  // through verbatim so the MCP tool layer can stringify them
  // however it likes.

  me() {
    return this.get('/me');
  }

  usage() {
    return this.get('/usage');
  }

  accounts() {
    return this.get('/accounts');
  }

  campaigns(accountId) {
    return this.get(`/accounts/${encodeURIComponent(accountId)}/campaigns`);
  }

  recommendations() {
    return this.get('/recommendations');
  }

  auditEvents({ limit, since, kind } = {}) {
    const params = new URLSearchParams();
    if (limit !== undefined) params.set('limit', String(limit));
    if (since) params.set('since', since);
    if (kind) params.set('kind', kind);
    const qs = params.toString();
    return this.get(`/audit-events${qs ? `?${qs}` : ''}`);
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
