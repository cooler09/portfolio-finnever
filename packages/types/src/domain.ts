import { z } from 'zod';

/**
 * Finnever domain model.
 *
 * The single most important modeling decision (see docs/architecture.md):
 * separate the *physical asset* (Property / Unit) from the *offering* (Listing).
 * The same property can be listed many times over the years, by different agents,
 * at different prices, for sale and then for rent.
 */

// --- Enums ------------------------------------------------------------------

export const PropertyType = z.enum([
  'condo',
  'coop', // NYC co-ops: you buy shares, not real property
  'townhouse',
  'single_family',
  'multi_family',
  'land',
]);
export type PropertyType = z.infer<typeof PropertyType>;

export const ListingType = z.enum(['sale', 'rental']);
export type ListingType = z.infer<typeof ListingType>;

/**
 * Status is the hardest field in the domain — a stale "active" listing that is
 * actually sold is the #1 consumer trust problem. Model the full lifecycle.
 */
export const ListingStatus = z.enum([
  'coming_soon',
  'active',
  'pending',
  'contingent',
  'sold',
  'rented',
  'withdrawn',
  'expired',
  'off_market',
]);
export type ListingStatus = z.infer<typeof ListingStatus>;

// --- Geo --------------------------------------------------------------------

export const GeoPoint = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
});
export type GeoPoint = z.infer<typeof GeoPoint>;

// --- Provenance -------------------------------------------------------------

/**
 * Every ingested record needs provenance. The *same* listing arrives from the
 * listing MLS and from syndicators — you need a canonical record + merge strategy
 * (see Feature 10: MLS ingestion + dedup).
 */
export const Provenance = z.object({
  sourceMls: z.string(), // e.g. "REBNY-RLS", "manual", "syndicator:zillow"
  sourceKey: z.string(), // stable key within that source
  lastModified: z.string().datetime(), // source ModificationTimestamp
  ingestedAt: z.string().datetime(),
});
export type Provenance = z.infer<typeof Provenance>;

// --- Core entities ----------------------------------------------------------

/** Building — needed for multi-family / condo / co-op with many units. */
export const Building = z.object({
  id: z.string().uuid(),
  name: z.string().nullable(),
  address: z.string(),
  city: z.string(),
  state: z.string().length(2),
  postalCode: z.string(),
  geo: GeoPoint,
  yearBuilt: z.number().int().nullable(),
  amenities: z.array(z.string()).default([]),
});
export type Building = z.infer<typeof Building>;

/** Property / Unit — the durable physical asset. Persists across listings. */
export const Property = z.object({
  id: z.string().uuid(),
  buildingId: z.string().uuid().nullable(),
  unit: z.string().nullable(), // "4B" for a condo/co-op unit
  propertyType: PropertyType,
  address: z.string(),
  city: z.string(),
  state: z.string().length(2),
  postalCode: z.string(),
  neighborhood: z.string().nullable(),
  geo: GeoPoint,
  beds: z.number().int().min(0),
  baths: z.number().min(0),
  sqft: z.number().int().min(0).nullable(),
  yearBuilt: z.number().int().nullable(),
});
export type Property = z.infer<typeof Property>;

/** Office / Brokerage — the licensed business entity. */
export const Office = z.object({
  id: z.string().uuid(),
  name: z.string(),
  licenseNumber: z.string().nullable(),
});
export type Office = z.infer<typeof Office>;

/** Agent / Member — licensed salesperson under an office. */
export const Agent = z.object({
  id: z.string().uuid(),
  officeId: z.string().uuid(),
  fullName: z.string(),
  email: z.string().email(),
  phone: z.string().nullable(),
  licenseNumber: z.string().nullable(),
  headshotUrl: z.string().url().nullable(),
  bio: z.string().nullable(),
});
export type Agent = z.infer<typeof Agent>;

/** Media — one listing has many photos/floor plans/video/3D tours. */
export const Media = z.object({
  id: z.string().uuid(),
  listingId: z.string().uuid(),
  kind: z.enum(['photo', 'floorplan', 'video', 'tour_3d']),
  url: z.string().url(),
  caption: z.string().nullable(),
  order: z.number().int().min(0),
});
export type Media = z.infer<typeof Media>;

/** Listing — the offering. Has a lifecycle; FK to the durable Property. */
export const Listing = z.object({
  id: z.string().uuid(),
  propertyId: z.string().uuid(),
  listAgentId: z.string().uuid(),
  listingType: ListingType,
  status: ListingStatus,
  listPrice: z.number().int().min(0), // cents
  description: z.string(),
  listedAt: z.string().datetime(),
  closedAt: z.string().datetime().nullable(),
  daysOnMarket: z.number().int().min(0),
  provenance: Provenance,
});
export type Listing = z.infer<typeof Listing>;

/** A listing joined with its property + agent + media, for read models. */
export const ListingDetail = Listing.extend({
  property: Property,
  agent: Agent.pick({ id: true, fullName: true, email: true, phone: true, headshotUrl: true }),
  media: z.array(Media),
});
export type ListingDetail = z.infer<typeof ListingDetail>;

/** Append-only price/status history for a listing (drives "price reduced" badges, DOM). */
export const PriceHistoryEvent = z.object({
  id: z.string().uuid(),
  listingId: z.string().uuid(),
  at: z.string().datetime(),
  eventType: z.enum(['listed', 'price_change', 'status_change']),
  oldPrice: z.number().int().nullable(),
  newPrice: z.number().int().nullable(),
  oldStatus: ListingStatus.nullable(),
  newStatus: ListingStatus.nullable(),
});
export type PriceHistoryEvent = z.infer<typeof PriceHistoryEvent>;

/** Lead / Inquiry — the revenue object. Instrument it heavily. */
export const LeadStatus = z.enum(['new', 'contacted', 'qualified', 'closed', 'lost']);
export type LeadStatus = z.infer<typeof LeadStatus>;

export const LeadChannel = z.enum(['web', 'mobile', 'partner', 'phone']);
export type LeadChannel = z.infer<typeof LeadChannel>;

export const Lead = z.object({
  id: z.string().uuid(),
  listingId: z.string().uuid(),
  assignedAgentId: z.string().uuid().nullable(),
  name: z.string(),
  email: z.string().email(),
  phone: z.string().nullable(),
  message: z.string().nullable(),
  intent: z.enum(['tour', 'question', 'offer']),
  channel: LeadChannel,
  status: LeadStatus,
  // Feature 05 (AI lead triage) populates these:
  score: z.number().min(0).max(100).nullable(),
  scoreReason: z.string().nullable(),
  createdAt: z.string().datetime(),
});
export type Lead = z.infer<typeof Lead>;

/** Saved search — a standing query re-evaluated against the live listing stream. */
export const SavedSearchCriteria = z.object({
  q: z.string().optional(),
  listingType: ListingType.optional(),
  propertyTypes: z.array(PropertyType).optional(),
  minPrice: z.number().int().optional(),
  maxPrice: z.number().int().optional(),
  minBeds: z.number().int().optional(),
  minBaths: z.number().int().optional(),
  neighborhoods: z.array(z.string()).optional(),
  // arbitrary map polygon [ [lng,lat], ... ] for drawn-area search
  polygon: z.array(z.tuple([z.number(), z.number()])).optional(),
});
export type SavedSearchCriteria = z.infer<typeof SavedSearchCriteria>;

export const SavedSearch = z.object({
  id: z.string().uuid(),
  userId: z.string().uuid(),
  name: z.string(),
  criteria: SavedSearchCriteria,
  cadence: z.enum(['instant', 'daily', 'weekly']),
  createdAt: z.string().datetime(),
});
export type SavedSearch = z.infer<typeof SavedSearch>;

/** Consumer / user account. */
export const User = z.object({
  id: z.string().uuid(),
  email: z.string().email(),
  fullName: z.string().nullable(),
  savedListingIds: z.array(z.string().uuid()).default([]),
});
export type User = z.infer<typeof User>;
