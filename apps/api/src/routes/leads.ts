import { Hono } from 'hono';
import { z } from 'zod';
import { LeadChannel } from '@finnever/types';
import { query } from '../db/postgres.js';
import { bus, makeEvent } from '../events/bus.js';
import { badRequest } from '../lib/http.js';

/**
 * Leads — the revenue object.
 *
 * POST /leads works: it inserts the lead and publishes `lead.captured`, which
 * fans out to consumers (analytics ingest, AI triage, agent notification).
 * The scoring/routing reaction is Feature 05 (a bus consumer), not this handler.
 *
 * GET /leads?agentId=... backs the agent inbox used by the SvelteKit dashboard
 * and the Expo mobile app (Feature 09).
 */
export const leads = new Hono();

const CreateLead = z.object({
  listingId: z.string().uuid(),
  name: z.string().min(1),
  email: z.string().email(),
  phone: z.string().optional(),
  message: z.string().optional(),
  intent: z.enum(['tour', 'question', 'offer']).default('question'),
  channel: LeadChannel.default('web'),
});

leads.post('/', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = CreateLead.safeParse(body);
  if (!parsed.success) return badRequest(c, 'invalid lead', parsed.error.flatten());
  const l = parsed.data;

  const res = await query<{ id: string; created_at: Date }>(
    `INSERT INTO leads (listing_id, name, email, phone, message, intent, channel)
     VALUES ($1,$2,$3,$4,$5,$6,$7)
     RETURNING id, created_at`,
    [l.listingId, l.name, l.email, l.phone ?? null, l.message ?? null, l.intent, l.channel],
  );
  const leadId = res.rows[0]!.id;

  await bus.publish(
    makeEvent('lead.captured', l.listingId, {
      leadId,
      listingId: l.listingId,
      channel: l.channel,
      intent: l.intent,
    }),
  );

  return c.json({ id: leadId, status: 'new' }, 201);
});

leads.get('/', async (c) => {
  const agentId = c.req.query('agentId');
  // Alias to camelCase so the response matches the `Lead` shape in @finnever/types
  // (Date columns serialize to ISO strings via c.json). Keeps every surface on
  // the shared contract instead of leaking snake_case rows to clients.
  const rows = await query(
    `SELECT id,
            listing_id        AS "listingId",
            assigned_agent_id AS "assignedAgentId",
            name, email, phone, message, intent, channel, status,
            score,
            score_reason      AS "scoreReason",
            created_at        AS "createdAt"
     FROM leads
     ${agentId ? 'WHERE assigned_agent_id = $1' : ''}
     ORDER BY created_at DESC
     LIMIT 100`,
    agentId ? [agentId] : [],
  );
  return c.json({ results: rows.rows });
});
