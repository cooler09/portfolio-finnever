import { z } from 'zod';
import { ListingDetail, ListingType, PropertyType } from './domain';

/**
 * Search contract. The hard query (see Feature 01):
 *   "active 2-bed condos, $800k–$1.2M, within this map viewport, sorted by
 *    newest, paginated, sub-200ms" — over a denormalized read model.
 */

// Coerce query-string values (all strings) into typed params.
export const SearchQuery = z.object({
  q: z.string().optional(),
  listingType: ListingType.optional(),
  propertyType: z
    .union([PropertyType, z.array(PropertyType)])
    .transform((v) => (Array.isArray(v) ? v : v ? [v] : undefined))
    .optional(),
  minPrice: z.coerce.number().int().min(0).optional(),
  maxPrice: z.coerce.number().int().min(0).optional(),
  minBeds: z.coerce.number().int().min(0).optional(),
  minBaths: z.coerce.number().min(0).optional(),
  neighborhood: z.string().optional(),

  // Map viewport (geo_bounding_box). All four required together.
  bbox: z
    .string()
    .regex(/^-?\d+(\.\d+)?,-?\d+(\.\d+)?,-?\d+(\.\d+)?,-?\d+(\.\d+)?$/)
    .optional(), // "minLng,minLat,maxLng,maxLat"

  // Radius search (geo_distance).
  near: z
    .string()
    .regex(/^-?\d+(\.\d+)?,-?\d+(\.\d+)?$/)
    .optional(), // "lng,lat"
  radiusKm: z.coerce.number().positive().optional(),

  sort: z.enum(['newest', 'price_asc', 'price_desc', 'beds_desc']).default('newest'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(24),
});
export type SearchQuery = z.infer<typeof SearchQuery>;

export const SearchResults = z.object({
  results: z.array(ListingDetail),
  page: z.number().int(),
  pageSize: z.number().int(),
  total: z.number().int(),
  /** Facet counts for the filter sidebar (precomputed server-side). */
  facets: z
    .object({
      propertyType: z.record(z.string(), z.number()),
      listingType: z.record(z.string(), z.number()),
    })
    .optional(),
});
export type SearchResults = z.infer<typeof SearchResults>;

/** Map-cluster aggregation: at zoomed-out levels return cluster counts per cell. */
export const MapCluster = z.object({
  geohash: z.string(),
  lat: z.number(),
  lng: z.number(),
  count: z.number().int(),
});
export type MapCluster = z.infer<typeof MapCluster>;
