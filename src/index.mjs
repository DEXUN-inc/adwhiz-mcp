#!/usr/bin/env node
/**
 * DEXUN AdWhiz MCP server entry point.
 *
 * Run by Claude Desktop / Cursor via stdio. Install by adding the
 * following to your MCP config (see README.md):
 *
 *   {
 *     "mcpServers": {
 *       "adwhiz": {
 *         "command": "node",
 *         "args": ["/absolute/path/to/mcp-server/src/index.mjs"],
 *         "env": { "ADWHIZ_API_KEY": "dxk_live_..." }
 *       }
 *     }
 *   }
 *
 * No runtime dependencies — pure Node 18+ + fetch.
 */

import { runServer } from './protocol.mjs';
import { TOOLS } from './tools.mjs';

// stderr is the only safe place to log — stdout is the JSON-RPC
// channel and any stray text on it crashes the client.
const logger = (msg) => process.stderr.write(`[adwhiz-mcp] ${msg}\n`);

runServer({
  tools: TOOLS,
  serverInfo: {
    name: 'adwhiz',
    version: '0.1.0',
  },
  logger,
}).catch((err) => {
  logger(`fatal: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
