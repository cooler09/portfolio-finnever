import { env } from '$env/dynamic/public';
import type { Lead } from '@finnever/types';

/**
 * Thin client for the Finnever API (Hono, default :8787).
 *
 * All calls take the SvelteKit `fetch` handed in from a `load` function so that
 * requests are traced, deduped, and (during SSR) issued in-process. Never call
 * the global `fetch` here.
 */
export const API_URL = env.PUBLIC_API_URL || 'http://localhost:8787';

/** SvelteKit's load-scoped fetch. */
type Fetch = typeof globalThis.fetch;

/**
 * GET /leads — the recent-leads inbox (most recent 100, newest first).
 * Optionally scope to one agent via `?agentId=`. The API returns objects in the
 * shared camelCase `Lead` shape (see @finnever/types), so no wire-format mapping.
 */
export async function fetchRecentLeads(fetchFn: Fetch, agentId?: string): Promise<Lead[]> {
  const qs = agentId ? `?agentId=${encodeURIComponent(agentId)}` : '';
  const res = await fetchFn(`${API_URL}/leads${qs}`);
  if (!res.ok) throw new Error(`GET /leads failed: ${res.status}`);
  const body = (await res.json()) as { results?: Lead[] };
  return body.results ?? [];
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
  if (!agentId) return null; // no current-agent concept yet — show placeholder cards
  const res = await fetchFn(`${API_URL}/analytics/agents/${encodeURIComponent(agentId)}/summary`);
  // 501 today (Feature 03 not built). Treat any non-OK as "no data yet" so the
  // dashboard renders placeholder cards instead of failing the whole load.
  if (!res.ok) return null;
  return (await res.json()) as AgentSummary;
}
