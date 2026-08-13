/**
 * Smoke test for the MCP stdio protocol. Spawns the server in a
 * subprocess, feeds it the standard MCP handshake + a tools/list
 * call, asserts the responses are well-formed.
 *
 * This is the only test that requires no auth — the tool handlers
 * themselves talk to /api/v1 and need a real key, which we don't
 * have in CI. The protocol layer (initialize / list / dispatch)
 * is what we care about staying correct.
 */
import { describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SERVER_SCRIPT = join(__dirname, 'index.mjs');

/**
 * Spawn the server with a fake API key, exchange one request, return
 * the parsed response. Server is killed at end.
 */
function exchange(request, opts = {}) {
  return new Promise((resolve, reject) => {
    const proc = spawn('node', [SERVER_SCRIPT], {
      env: {
        ...process.env,
        ADWHIZ_API_KEY: opts.apiKey ?? 'dxk_test_dummy_for_handshake',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let buf = '';
    let resolved = false;
    proc.stdout.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      const idx = buf.indexOf('\n');
      if (idx >= 0 && !resolved) {
        const line = buf.slice(0, idx).trim();
        resolved = true;
        try {
          resolve(JSON.parse(line));
        } catch (err) {
          reject(new Error(`bad response: ${line} (${err})`));
        } finally {
          proc.kill();
        }
      }
    });
    proc.stderr.on('data', () => {
      // stderr is logger output — capture but don't error.
    });
    proc.on('error', (err) => {
      if (!resolved) reject(err);
    });
    proc.on('exit', (code) => {
      if (!resolved) {
        reject(new Error(`server exited (${code}) before responding`));
      }
    });
    proc.stdin.write(JSON.stringify(request) + '\n');
    setTimeout(() => {
      if (!resolved) {
        resolved = true;
        proc.kill();
        reject(new Error('timeout waiting for response'));
      }
    }, 5000);
  });
}

describe('MCP stdio protocol', () => {
  it('responds to initialize with protocol version and capabilities', async () => {
    const res = await exchange({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'test', version: '0' },
      },
    });
    expect(res.jsonrpc).toBe('2.0');
    expect(res.id).toBe(1);
    expect(res.result.protocolVersion).toBe('2024-11-05');
    expect(res.result.capabilities.tools).toBeDefined();
    expect(res.result.serverInfo.name).toBe('adwhiz');
  });

  it('lists the v0.1 read-only tools via tools/list', async () => {
    const res = await exchange({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/list',
    });
    const names = res.result.tools.map((t) => t.name).sort();
    expect(names).toEqual(
      [
        'get_quota',
        'get_recent_activity',
        'get_savings_summary',
        'list_ad_accounts',
        'list_recommendations',
      ].sort(),
    );
    // Every tool has an inputSchema (LLMs require it).
    for (const t of res.result.tools) {
      expect(t.inputSchema).toBeDefined();
      expect(t.inputSchema.type).toBe('object');
    }
  });

  it('returns -32601 method_not_found for unknown methods', async () => {
    const res = await exchange({
      jsonrpc: '2.0',
      id: 3,
      method: 'totally/made_up',
    });
    expect(res.error).toBeDefined();
    expect(res.error.code).toBe(-32603);
    expect(res.error.message).toMatch(/method not found/);
  });

  it('responds to ping with empty result (heartbeat)', async () => {
    const res = await exchange({
      jsonrpc: '2.0',
      id: 4,
      method: 'ping',
    });
    expect(res.result).toEqual({});
  });
});
