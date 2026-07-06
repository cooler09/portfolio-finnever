import { Hono } from 'hono';
import { SearchQuery } from '@finnever/types';
import { listListings } from '../lib/listing-repo.js';

/**
 * Feature 01 — Geospatial search (Postgres + PostGIS).
 *
 * The exercise: turn map-viewport (bbox), radius (near + radiusKm), and drawn
 * polygon parameters into PostGIS predicates against `properties.geom`
 * (ST_MakeEnvelope / ST_DWithin / ST_Contains, GiST index). Also return
 * map-cluster aggregations (ST_SnapToGrid or a geohash) for zoomed-out views,
 * and precomputed facet counts for the filter sidebar.
 *
 * See docs/features/01-postgis-geo-search.md.
 *
 * Until you implement it, this returns a NON-GEO fallback (recent listings that
 * match the non-spatial filters), ignoring bbox/near/polygon — so the portal
 * map still renders pins, just not actually filtered by geography.
 */
export const search = new Hono();

search.get('/', async (c) => {
  const parsed = SearchQuery.safeParse(c.req.query());
  if (!parsed.success) {
    return c.json({ error: 'bad_request', details: parsed.error.flatten() }, 400);
  }
  const q = parsed.data;

  // TODO(Feature 01): replace this fallback with a PostGIS query that honors
  // q.bbox / q.near+q.radiusKm / q.polygon.
  const usingGeo = Boolean(q.bbox || q.near || (c.req.query('polygon') ?? ''));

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

  c.header('x-finnever-geo', usingGeo ? 'ignored-todo-feature-01' : 'not-requested');
  return c.json({ results, page: q.page, pageSize: q.pageSize, total });
});

// Feature 01 (stretch): map-cluster counts per grid cell for zoomed-out views.
search.get('/clusters', (c) => {
  return c.json(
    {
      error: 'not_implemented',
      feature: 'map clustering (Feature 01)',
      todo: 'Aggregate properties.geom into grid cells — see docs/features/01-postgis-geo-search.md',
    },
    501,
  );
});
