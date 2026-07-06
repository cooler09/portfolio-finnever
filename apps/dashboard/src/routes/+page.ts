import { fetchAgentSummary, fetchRecentLeads, type AgentSummary } from '$lib/api';
import type { Lead } from '@finnever/types';
import type { PageLoad } from './$types';

/**
 * Dashboard data load.
 *
 * Runs on the server during SSR and again on client navigation, using the
 * SvelteKit `fetch`. If the API is unreachable (not started / not seeded) we
 * degrade gracefully to an empty inbox + a flag the page uses to show a
 * "start the API" note, rather than throwing a 500.
 */
export const load: PageLoad = async ({ fetch }) => {
  let leads: Lead[] = [];
  let summary: AgentSummary | null = null;
  let apiReachable = true;

  try {
    // "" = all agents (no agentId filter); scope later once auth lands.
    [leads, summary] = await Promise.all([
      fetchRecentLeads(fetch),
      fetchAgentSummary(fetch, ''),
    ]);
  } catch {
    apiReachable = false;
  }

  return { leads, summary, apiReachable };
};
