import { Hono } from 'hono';
import { z } from 'zod';
import { bus, makeEvent } from '../events/bus.js';
import { badRequest } from '../lib/http.js';

/**
 * Engagement tracking. POST /events/view emits a `listing.viewed` event onto the
 * bus. In dev (memory bus) this fans out to the logging consumer; once you build
 * Feature 02 it also lands in ClickHouse for the agent dashboard.
 */
export const track = new Hono();

const ViewEvent = z.object({
  listingId: z.string().uuid(),
  sessionId: z.string().min(1),
  surface: z.enum(['web', 'mobile', 'dashboard']).default('web'),
  referrer: z.string().nullable().default(null),
});

track.post('/view', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = ViewEvent.safeParse(body);
  if (!parsed.success) return badRequest(c, 'invalid view event', parsed.error.flatten());
  const v = parsed.data;

  await bus.publish(
    makeEvent('listing.viewed', v.listingId, {
      listingId: v.listingId,
      sessionId: v.sessionId,
      surface: v.surface,
      referrer: v.referrer,
    }),
  );

  return c.body(null, 202);
});
