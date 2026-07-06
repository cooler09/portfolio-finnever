import { z } from 'zod';
import { ListingStatus } from './domain';

/**
 * Event contracts — the AsyncAPI-style spec for Finnever's event-driven core.
 *
 * A single business event fans out to many consumers. Example: `lead.captured`
 * simultaneously notifies the agent (Expo push), scores the lead (Python ML),
 * writes to ClickHouse for analytics, and triggers an email — without the
 * lead-capture handler knowing or waiting on any of them.
 *
 * Producers and consumers both honor these schemas. A malformed event silently
 * breaks downstream consumers, so validate on publish AND on consume.
 */

// Every event shares this envelope.
export const EventEnvelope = z.object({
  id: z.string().uuid(),
  type: z.string(),
  /** Partition/ordering key — usually the aggregate id (e.g. listingId). */
  key: z.string(),
  occurredAt: z.string().datetime(),
  /** Monotonic per-key version for idempotency + out-of-order discard. */
  version: z.number().int().min(0),
});

function event<TType extends string, TSchema extends z.ZodTypeAny>(type: TType, data: TSchema) {
  return EventEnvelope.extend({
    type: z.literal(type),
    data,
  });
}

// --- Listing lifecycle ------------------------------------------------------

export const ListingCreated = event(
  'listing.created',
  z.object({ listingId: z.string().uuid(), propertyId: z.string().uuid() }),
);

export const ListingPriceChanged = event(
  'listing.price_changed',
  z.object({
    listingId: z.string().uuid(),
    oldPrice: z.number().int(),
    newPrice: z.number().int(),
  }),
);

export const ListingStatusChanged = event(
  'listing.status_changed',
  z.object({
    listingId: z.string().uuid(),
    oldStatus: ListingStatus,
    newStatus: ListingStatus,
  }),
);

// --- Leads ------------------------------------------------------------------

export const LeadCaptured = event(
  'lead.captured',
  z.object({
    leadId: z.string().uuid(),
    listingId: z.string().uuid(),
    channel: z.string(),
    intent: z.string(),
  }),
);

export const LeadScored = event(
  'lead.scored',
  z.object({
    leadId: z.string().uuid(),
    score: z.number().min(0).max(100),
    reason: z.string(),
    assignedAgentId: z.string().uuid().nullable(),
  }),
);

// --- Engagement (feeds ClickHouse) ------------------------------------------

export const ListingViewed = event(
  'listing.viewed',
  z.object({
    listingId: z.string().uuid(),
    sessionId: z.string(),
    surface: z.enum(['web', 'mobile', 'dashboard']),
    referrer: z.string().nullable(),
  }),
);

export const ListingSaved = event(
  'listing.saved',
  z.object({ listingId: z.string().uuid(), userId: z.string().uuid() }),
);

// --- Union of everything on the bus ----------------------------------------

export const FinneverEvent = z.discriminatedUnion('type', [
  ListingCreated,
  ListingPriceChanged,
  ListingStatusChanged,
  LeadCaptured,
  LeadScored,
  ListingViewed,
  ListingSaved,
]);
export type FinneverEvent = z.infer<typeof FinneverEvent>;

export type EventType = FinneverEvent['type'];

/** Helper: narrow an event by type. */
export type EventOf<T extends EventType> = Extract<FinneverEvent, { type: T }>;
