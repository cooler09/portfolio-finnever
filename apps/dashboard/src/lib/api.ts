import { PUBLIC_API_URL } from '$env/static/public';
import type { Lead } from '@finnever/types';

/**
 * Thin client for the Finnever API (Hono, default :8787).
 *
 * All calls take the SvelteKit `fetch` handed in from a `load` function so that
 * requests are traced, deduped, and (during SSR) issued in-process. Never call
 * the global `fetch` here.
 */
export const API_URL = PUBLIC_API_URL || 'http://localhost:8787';

/** SvelteKit's load-scoped fetch. */
type Fetch = typeof globalThis.fetch;

/**
 * Shape the API actually returns for GET /leads: raw Postgres rows (snake_case).
 * We keep this local and map to the canonical camelCase `Lead` so the UI codes
 * against the shared @finnever/types contract, not the wire format.
 */
interface LeadRow {
  id: string;
  listing_id: string;
  assigned_agent_id: string | null;
  name: string;
  email: string;
  phone: string | null;
  message: string | null;
  intent: Lead['intent'];
  channel: Lead['channel'];
  status: Lead['status'];
  score: number | null;
  score_reason: string | null;
  created_at: string;
}

function toLead(r: LeadRow): Lead {
  return {
    id: r.id,
    listingId: r.listing_id,
    assignedAgentId: r.assigned_agent_id,
    name: r.name,
    email: r.email,
    phone: r.phone,
    message: r.message,
    intent: r.intent,
    channel: r.channel,
    status: r.status,
    score: r.score,
    scoreReason: r.score_reason,
    createdAt: r.created_at,
  };
}

/**
 * GET /leads — the recent-leads inbox (most recent 100, newest first).
 * Optionally scope to one agent via `?agentId=`.
 */
export async function fetchRecentLeads(fetchFn: Fetch, agentId?: string): Promise<Lead[]> {
  const qs = agentId ? `?agentId=${encodeURIComponent(agentId)}` : '';
  const res = await fetchFn(`${API_URL}/leads${qs}`);
  if (!res.ok) throw new Error(`GET /leads failed: ${res.status}`);
  const body = (await res.json()) as { results?: LeadRow[] };
  return (body.results ?? []).map(toLead);
}

/** Portfolio summary for an agent (total views, leads, conversion, avg DOM). */
export interface AgentSummary {
  totalViews: number;
  leads: number;
  conversion: number; // 0..1
  avgDaysOnMarket: number;
}

/**
 * GET /analytics/agents/:id/summary — Feature 03.
 *
 * The endpoint is a 501 stub today, so this returns `null` on 501 to let the UI
 * render a "build this feature" placeholder instead of throwing. Once Feature 03
 * lands (ClickHouse rollups), it will return real numbers unchanged.
 */
export async function fetchAgentSummary(
  fetchFn: Fetch,
  agentId: string,
): Promise<AgentSummary | null> {
  const res = await fetchFn(`${API_URL}/analytics/agents/${encodeURIComponent(agentId)}/summary`);
  if (res.status === 501) return null; // not implemented yet — expected
  if (!res.ok) throw new Error(`GET /analytics/agents/:id/summary failed: ${res.status}`);
  return (await res.json()) as AgentSummary;
}
