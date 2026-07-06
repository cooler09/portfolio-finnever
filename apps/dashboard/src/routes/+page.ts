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
  let apiReachable = true;

  // The leads inbox is the working slice — only its failure means the API is down.
  try {
    leads = await fetchRecentLeads(fetch);
  } catch {
    apiReachable = false;
  }

  // Analytics is a Feature 03 TODO; it must never block the inbox, so fetch it
  // independently and swallow failures ("" = no current agent yet → null).
  const summary: AgentSummary | null = await fetchAgentSummary(fetch, '').catch(() => null);

  return { leads, summary, apiReachable };
};
