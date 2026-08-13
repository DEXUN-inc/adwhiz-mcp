/**
 * Minimal MCP stdio protocol implementation. The official
 * @modelcontextprotocol/sdk package is the obvious dependency to
 * reach for, but we deliberately keep this zero-dep:
 *
 *   - End users install the server into Claude Desktop's MCP config
 *     by pointing at a single Node script. Zero `npm install` step.
 *   - The MCP wire format is JSON-RPC 2.0 framed by Content-Length
 *     headers (for HTTP-like transports) OR just line-delimited
 *     JSON over stdio. Claude Desktop uses the latter — newline-
 *     terminated JSON on each side.
 *   - We need 4 methods: initialize, tools/list, tools/call, and
 *     ping. Implementing them by hand is ~80 lines.
 *
 * Spec reference: https://modelcontextprotocol.io/specification
 * Protocol version we negotiate to: 2024-11-05 (the public stable
 * one as of writing).
 */

const PROTOCOL_VERSION = '2024-11-05';

/**
 * Start a stdio MCP server with the given tool handlers. Returns a
 * Promise that never resolves under normal operation (the process
 * is meant to live as long as the parent client).
 *
 * `tools` is an array of `{ name, description, inputSchema, handler }`.
 * The handler receives the parsed args and returns either a string
 * (rendered as a text content block) or an object `{ content: [...] }`
 * for richer responses.
 *
 * `serverInfo` is the `{ name, version }` pair surfaced to the client.
 */
export function runServer({ tools, serverInfo, logger = () => {} }) {
  // Index tools by name for O(1) dispatch.
  const toolMap = new Map(tools.map((t) => [t.name, t]));

  // Buffer for partial messages on stdin. JSON-RPC requests are
  // newline-delimited but a single chunk may not contain a complete
  // newline — accumulate until we have one.
  let inbuf = '';

  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    inbuf += chunk;
    let idx;
    while ((idx = inbuf.indexOf('\n')) >= 0) {
      const line = inbuf.slice(0, idx).trim();
      inbuf = inbuf.slice(idx + 1);
      if (!line) continue;
      handleLine(line, { toolMap, serverInfo, logger });
    }
  });

  process.stdin.on('end', () => {
    // Client disconnected — exit cleanly. Logs to stderr so the
    // client's transcript stays clean.
    logger('stdin closed, exiting');
    process.exit(0);
  });

  // Returning a never-resolving Promise so the caller can `await` if
  // they want symmetry with the SDK's `await server.start()`.
  return new Promise(() => {});
}

function handleLine(line, ctx) {
  let req;
  try {
    req = JSON.parse(line);
  } catch (err) {
    // Malformed line — JSON-RPC says we can't even respond because
    // we don't have an id. Just log and drop.
    ctx.logger(`malformed JSON-RPC line: ${err}`);
    return;
  }
  dispatch(req, ctx).then(
    (result) => {
      if (req.id !== undefined) sendResponse(req.id, { result });
    },
    (err) => {
      if (req.id !== undefined) {
        sendResponse(req.id, {
          error: {
            // -32603 = internal error in JSON-RPC spec.
            code: -32603,
            message: err instanceof Error ? err.message : String(err),
          },
        });
      }
    },
  );
}

function sendResponse(id, body) {
  const msg = JSON.stringify({ jsonrpc: '2.0', id, ...body });
  process.stdout.write(msg + '\n');
}

async function dispatch(req, ctx) {
  switch (req.method) {
    case 'initialize':
      // Negotiate protocol version + announce capabilities. We
      // expose only `tools` capability for v1 — no resources / prompts.
      return {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: ctx.serverInfo,
      };

    case 'ping':
      return {};

    case 'tools/list':
      return {
        tools: Array.from(ctx.toolMap.values()).map((t) => ({
          name: t.name,
          title: t.title,
          description: t.description,
          inputSchema: t.inputSchema,
          annotations: t.annotations,
        })),
      };

    case 'tools/call': {
      const name = req.params?.name;
      const tool = ctx.toolMap.get(name);
      if (!tool) {
        throw new Error(`unknown tool: ${name}`);
      }
      const args = req.params?.arguments ?? {};
      const out = await tool.handler(args);
      // Allow handler to return a string (shorthand) or a full
      // content array (richer).
      if (typeof out === 'string') {
        return { content: [{ type: 'text', text: out }] };
      }
      if (Array.isArray(out)) {
        return { content: out };
      }
      return out;
    }

    case 'notifications/initialized':
      // Sent by the client after initialize completes. No response
      // expected (notifications have no id) — just acknowledge by
      // not erroring.
      return undefined;

    default:
      // Unknown method — JSON-RPC says reply with -32601.
      const err = new Error(`method not found: ${req.method}`);
      err.code = -32601;
      throw err;
  }
}
