import type { ListingDetail } from '@finnever/types';
import { query } from '../db/postgres.js';

/**
 * Reads listings joined into the `ListingDetail` read model (listing + property
 * + agent + media). Used by the working listings route and as the non-geo
 * fallback in the search route (Feature 01 replaces the fallback with PostGIS).
 */

const SELECT = `
  SELECT
    l.id, l.property_id, l.list_agent_id, l.listing_type, l.status,
    l.list_price, l.description, l.listed_at, l.closed_at, l.days_on_market,
    l.source_mls, l.source_key, l.last_modified, l.ingested_at,
    p.building_id, p.unit, p.property_type, p.address, p.city, p.state,
    p.postal_code, p.neighborhood, ST_X(p.geom) AS lng, ST_Y(p.geom) AS lat,
    p.beds, p.baths, p.sqft, p.year_built,
    a.id AS agent_id, a.full_name, a.email AS agent_email, a.phone AS agent_phone, a.headshot_url,
    COALESCE(m.media, '[]'::json) AS media
  FROM listings l
  JOIN properties p ON p.id = l.property_id
  JOIN agents a ON a.id = l.list_agent_id
  LEFT JOIN LATERAL (
    SELECT json_agg(json_build_object(
      'id', md.id, 'listingId', md.listing_id, 'kind', md.kind,
      'url', md.url, 'caption', md.caption, 'order', md.sort_order
    ) ORDER BY md.sort_order) AS media
    FROM media md WHERE md.listing_id = l.id
  ) m ON true
`;

/* eslint-disable @typescript-eslint/no-explicit-any */
function mapRow(r: any): ListingDetail {
  return {
    id: r.id,
    propertyId: r.property_id,
    listAgentId: r.list_agent_id,
    listingType: r.listing_type,
    status: r.status,
    listPrice: Number(r.list_price),
    description: r.description,
    listedAt: (r.listed_at as Date).toISOString(),
    closedAt: r.closed_at ? (r.closed_at as Date).toISOString() : null,
    daysOnMarket: Number(r.days_on_market),
    provenance: {
      sourceMls: r.source_mls,
      sourceKey: r.source_key,
      lastModified: (r.last_modified as Date).toISOString(),
      ingestedAt: (r.ingested_at as Date).toISOString(),
    },
    property: {
      id: r.property_id,
      buildingId: r.building_id,
      unit: r.unit,
      propertyType: r.property_type,
      address: r.address,
      city: r.city,
      state: r.state,
      postalCode: r.postal_code,
      neighborhood: r.neighborhood,
      geo: { lat: Number(r.lat), lng: Number(r.lng) },
      beds: Number(r.beds),
      baths: Number(r.baths),
      sqft: r.sqft === null ? null : Number(r.sqft),
      yearBuilt: r.year_built === null ? null : Number(r.year_built),
    },
    agent: {
      id: r.agent_id,
      fullName: r.full_name,
      email: r.agent_email,
      phone: r.agent_phone,
      headshotUrl: r.headshot_url,
    },
    media: r.media,
  };
}
/* eslint-enable @typescript-eslint/no-explicit-any */

export interface ListListingsParams {
  listingType?: string;
  propertyType?: string[];
  minPrice?: number;
  maxPrice?: number;
  minBeds?: number;
  minBaths?: number;
  neighborhood?: string;
  q?: string;
  sort?: string;
  limit: number;
  offset: number;
}

export async function listListings(
  p: ListListingsParams,
): Promise<{ results: ListingDetail[]; total: number }> {
  const where: string[] = [`l.status IN ('active','coming_soon','pending','contingent')`];
  const args: unknown[] = [];

  const add = (clause: string, value: unknown) => {
    args.push(value);
    where.push(clause.replace('$?', `$${args.length}`));
  };

  if (p.listingType) add('l.listing_type = $?', p.listingType);
  if (p.propertyType?.length) add('p.property_type = ANY($?)', p.propertyType);
  if (p.minPrice !== undefined) add('l.list_price >= $?', p.minPrice);
  if (p.maxPrice !== undefined) add('l.list_price <= $?', p.maxPrice);
  if (p.minBeds !== undefined) add('p.beds >= $?', p.minBeds);
  if (p.minBaths !== undefined) add('p.baths >= $?', p.minBaths);
  if (p.neighborhood) add('p.neighborhood = $?', p.neighborhood);
  if (p.q) add('p.address ILIKE $?', `%${p.q}%`);

  const whereSql = `WHERE ${where.join(' AND ')}`;
  const orderSql =
    p.sort === 'price_asc'
      ? 'ORDER BY l.list_price ASC'
      : p.sort === 'price_desc'
        ? 'ORDER BY l.list_price DESC'
        : p.sort === 'beds_desc'
          ? 'ORDER BY p.beds DESC, l.listed_at DESC'
          : 'ORDER BY l.listed_at DESC';

  const totalRes = await query<{ count: string }>(
    `SELECT count(*)::text AS count FROM listings l JOIN properties p ON p.id = l.property_id ${whereSql}`,
    args,
  );
  const total = Number(totalRes.rows[0]?.count ?? 0);

  const rows = await query(
    `${SELECT} ${whereSql} ${orderSql} LIMIT $${args.length + 1} OFFSET $${args.length + 2}`,
    [...args, p.limit, p.offset],
  );

  return { results: rows.rows.map(mapRow), total };
}

export async function getListing(id: string): Promise<ListingDetail | null> {
  const rows = await query(`${SELECT} WHERE l.id = $1`, [id]);
  const row = rows.rows[0];
  return row ? mapRow(row) : null;
}
