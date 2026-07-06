import { Hono } from 'hono';
import { SearchQuery } from '@finnever/types';
import { getListing, listListings } from '../lib/listing-repo.js';
import { notFound } from '../lib/http.js';

/**
 * Listings — the working vertical slice. Backed directly by Postgres.
 * (Feature 01 adds a dedicated geo-aware /search endpoint; this list endpoint
 * powers the portal's simple browse + filters.)
 */
export const listings = new Hono();

listings.get('/', async (c) => {
  const parsed = SearchQuery.safeParse(c.req.query());
  if (!parsed.success) {
    return c.json({ error: 'bad_request', details: parsed.error.flatten() }, 400);
  }
  const q = parsed.data;
  const { results, total } = await listListings({
    listingType: q.listingType,
    propertyType: q.propertyType,
    minPrice: q.minPrice,
    maxPrice: q.maxPrice,
    minBeds: q.minBeds,
    minBaths: q.minBaths,
    neighborhood: q.neighborhood,
    q: q.q,
    sort: q.sort,
    limit: q.pageSize,
    offset: (q.page - 1) * q.pageSize,
  });

  return c.json({ results, page: q.page, pageSize: q.pageSize, total });
});

listings.get('/:id', async (c) => {
  const listing = await getListing(c.req.param('id'));
  if (!listing) return notFound(c, 'listing not found');
  return c.json(listing);
});
