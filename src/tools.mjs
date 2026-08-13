/**
 * Tool definitions for the MCP server. Each entry is consumed by
 * `protocol.mjs` and surfaced to the MCP client (Claude Desktop /
 * Cursor) via tools/list.
 *
 * Design rules for tools:
 *   1. READ-ONLY for v1. No `apply` / `pause` / `delete` mutations
 *      yet — those need the same approval pipeline as the dashboard
 *      (audit log + holdout assignment + rollback) and we don't
 *      want a stray Claude prompt to fire one. See
 *      docs/budget-optimizer-design.md "Validation plan" — we're
 *      still in shadow mode.
 *   2. Tool descriptions written for an LLM consumer. Be explicit
 *      about what each tool answers, what its arguments mean, and
 *      when NOT to call it. LLMs decide whether to call a tool
 *      based on this text — vague descriptions cost users tokens.
 *   3. Output is a single text block per call. The LLM stitches
 *      together its own narrative around the data.
 */

import { AdwhizClient } from './client.mjs';

const client = new AdwhizClient();

export const TOOLS = [
  {
    name: 'list_ad_accounts',
    title: 'List connected ad accounts',
    annotations: { title: 'List connected ad accounts', readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    description:
      "List every advertising account the user has connected to DEXUN AdWhiz. Returns one row per account with platform (google_ads / meta_ads / tiktok_ads), human-readable name, and connection status. Use this when the user asks 'what accounts do I have' or wants to refer to one of their accounts by name in a follow-up question.",
    inputSchema: {
      type: 'object',
      properties: {},
      required: [],
    },
    async handler() {
      const data = await client.accounts();
      if (!data?.accounts || data.accounts.length === 0) {
        return 'No ad accounts connected yet. Visit https://app.7275.com/connect to link Google Ads, Meta Ads, or TikTok Ads accounts.';
      }
      const lines = data.accounts.map((a) => {
        const name = a.name || `(unnamed ${a.platform})`;
        const status = a.status === 'connected' ? '✓' : `(${a.status})`;
        return `${status} ${name} — ${a.platform} (id: ${a.id}, connected ${a.connectedAt})`;
      });
      return `Connected ad accounts (${data.accounts.length}):\n${lines.join('\n')}`;
    },
  },
  {
    name: 'list_recommendations',
    title: 'List AI optimization recommendations',
    annotations: { title: 'List AI optimization recommendations', readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    description:
      "List the AI's current open optimization recommendations across all the user's connected accounts. Each recommendation is one campaign-level action (increase budget / decrease budget / pause) with the predicted ROAS, confidence, and reason. Use this when the user asks 'what should I do' or 'what does the AI recommend'. Recommendations refresh daily.",
    inputSchema: {
      type: 'object',
      properties: {},
      required: [],
    },
    async handler() {
      const data = await client.recommendations();
      if (!data?.recommendations || data.recommendations.length === 0) {
        return 'No open recommendations right now. The AI runs daily and only surfaces high-confidence actions. Either no campaign needs a change, or the system is still gathering data on newly-connected accounts.';
      }
      const lines = data.recommendations.map((r) => {
        const conf =
          typeof r.confidence === 'number'
            ? `${(r.confidence * 100).toFixed(0)}% conf`
            : r.confidence;
        return `[${r.type}] ${r.title}\n  Reason: ${r.reason}\n  Impact: ${r.expected_impact}\n  ${conf}`;
      });
      return `Open recommendations (${data.recommendations.length}):\n\n${lines.join('\n\n')}`;
    },
  },
  {
    name: 'get_savings_summary',
    title: 'Get savings summary',
    annotations: { title: 'Get savings summary', readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    description:
      "Get the user's bottom-line: how much money the AI has saved them across all campaigns, broken down by time window (this month, last 7 days, lifetime). This is the headline number on their dashboard. Use this when the user asks 'is this working' / 'how much has it saved me' / 'what's the ROI'.",
    inputSchema: {
      type: 'object',
      properties: {},
      required: [],
    },
    async handler() {
      // savings live in the user's audit-events feed as subscription /
      // measure-outcome rows; the cleaner shape is /usage + a recent
      // window of audit events, but until the dedicated savings API
      // lands, we render `/usage` (rate-limit + tier) alongside an
      // unobtrusive note. When the dedicated endpoint ships, this
      // tool drops in unchanged.
      const me = await client.me();
      const tier = me?.tier ?? 'unknown';
      const email = me?.user?.email ?? 'unknown';
      return [
        'Savings summary is currently best viewed at https://app.7275.com/dashboard (the big number at the top).',
        '',
        `Account: ${email}`,
        `Plan tier: ${tier}`,
        '',
        'A dedicated /api/v1/savings endpoint is coming — until then this tool surfaces the dashboard URL plus your identity so Claude can reference you correctly.',
      ].join('\n');
    },
  },
  {
    name: 'get_recent_activity',
    title: 'Get recent account activity',
    annotations: { title: 'Get recent account activity', readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    description:
      "List the user's most recent security + system audit events (sign-ins, API key changes, OAuth connections, subscription changes, AI changes applied). Use this when the user asks 'what happened recently' or 'did anything change'. Optional `kind` filter restricts to one event type (e.g. 'sign_in').",
    inputSchema: {
      type: 'object',
      properties: {
        limit: {
          type: 'integer',
          description: 'How many events to return (default 20, max 200).',
        },
        kind: {
          type: 'string',
          description:
            "Filter to one event kind. Valid values: 'sign_in', 'sign_out', 'password_changed', 'api_key_created', 'api_key_revoked', 'ad_account_connected', 'ad_account_disconnected', 'ad_account_token_expired', 'subscription_changed', 'subscription_canceled'.",
        },
      },
      required: [],
    },
    async handler({ limit = 20, kind }) {
      const data = await client.auditEvents({ limit, kind });
      if (!data?.events || data.events.length === 0) {
        return 'No matching audit events in the requested window.';
      }
      const lines = data.events.map((e) => {
        const meta = e.meta ? ` ${JSON.stringify(e.meta)}` : '';
        const ip = e.ip ? ` (IP ${e.ip})` : '';
        return `${e.created_at} · ${e.kind}${ip}${meta}`;
      });
      return `Recent activity (${data.events.length} events):\n${lines.join('\n')}`;
    },
  },
  {
    name: 'get_quota',
    title: 'Get API quota status',
    annotations: { title: 'Get API quota status', readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    description:
      "Get the current rate-limit window for this API key — how many requests/min you're allowed (tier-dependent), how many you have left, and when the window resets. Use this to budget batch operations or diagnose why a previous tool call got rate-limited.",
    inputSchema: {
      type: 'object',
      properties: {},
      required: [],
    },
    async handler() {
      const data = await client.usage();
      return [
        `Tier: ${data.tier} (${data.environment})`,
        `Quota: ${data.limit_per_minute} requests/min`,
        `Remaining in current window: ${data.remaining}`,
        `Window resets at: ${data.reset_at}`,
      ].join('\n');
    },
  },
];
