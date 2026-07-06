import { randomUUID } from 'node:crypto';
import { pool, closePool } from './db/postgres.js';
import { clickhouse } from './db/clickhouse.js';

/**
 * Canonical seed. Re-runnable: it truncates and reloads.
 *
 *   pnpm seed
 *
 * Loads a small NYC listing set into Postgres and a month of sample view/lead
 * events into ClickHouse (so the agent dashboard has data before you build
 * Feature 02's ingestion).
 */

type Row = {
  address: string;
  unit: string | null;
  neighborhood: string;
  city: string;
  state: string;
  postal: string;
  lat: number;
  lng: number;
  propertyType: 'condo' | 'coop' | 'townhouse' | 'single_family' | 'multi_family' | 'land';
  beds: number;
  baths: number;
  sqft: number | null;
  yearBuilt: number | null;
  listingType: 'sale' | 'rental';
  status: 'active' | 'coming_soon' | 'pending' | 'sold';
  priceUsd: number;
  agent: number; // index into AGENTS
  photo: string; // seed for placeholder image
  description: string;
};

const AGENTS = [
  { fullName: 'Ryan Vance', email: 'ryan@finnever.example', phone: '212-555-0111' },
  { fullName: 'Nadia Okafor', email: 'nadia@finnever.example', phone: '212-555-0122' },
  { fullName: 'Marcus Reyes', email: 'marcus@finnever.example', phone: '212-555-0133' },
];

const LISTINGS: Row[] = [
  {
    address: '412 Broome St',
    unit: '5A',
    neighborhood: 'SoHo',
    city: 'New York',
    state: 'NY',
    postal: '10013',
    lat: 40.7212,
    lng: -74.0009,
    propertyType: 'condo',
    beds: 2,
    baths: 2,
    sqft: 1450,
    yearBuilt: 1912,
    listingType: 'sale',
    status: 'active',
    priceUsd: 2695000,
    agent: 0,
    photo: 'soho-loft',
    description: 'Sun-flooded cast-iron loft with 12-ft ceilings and original columns.',
  },
  {
    address: '412 Broome St',
    unit: '7B',
    neighborhood: 'SoHo',
    city: 'New York',
    state: 'NY',
    postal: '10013',
    lat: 40.7212,
    lng: -74.0009,
    propertyType: 'condo',
    beds: 3,
    baths: 2.5,
    sqft: 1980,
    yearBuilt: 1912,
    listingType: 'sale',
    status: 'active',
    priceUsd: 3850000,
    agent: 0,
    photo: 'soho-penthouse',
    description: 'Penthouse duplex with private roof cabana and skyline views.',
  },
  {
    address: '88 Greenwich St',
    unit: '1704',
    neighborhood: 'Financial District',
    city: 'New York',
    state: 'NY',
    postal: '10006',
    lat: 40.7075,
    lng: -74.0135,
    propertyType: 'condo',
    beds: 1,
    baths: 1,
    sqft: 720,
    yearBuilt: 2005,
    listingType: 'sale',
    status: 'active',
    priceUsd: 985000,
    agent: 1,
    photo: 'fidi-tower',
    description: 'High-floor one-bed with floor-to-ceiling harbor-facing glass.',
  },
  {
    address: '235 W 12th St',
    unit: null,
    neighborhood: 'West Village',
    city: 'New York',
    state: 'NY',
    postal: '10014',
    lat: 40.7375,
    lng: -74.0045,
    propertyType: 'townhouse',
    beds: 5,
    baths: 4.5,
    sqft: 4200,
    yearBuilt: 1899,
    listingType: 'sale',
    status: 'active',
    priceUsd: 9750000,
    agent: 0,
    photo: 'wv-townhouse',
    description: 'Landmarked Greek Revival townhouse with garden and elevator.',
  },
  {
    address: '15 E 69th St',
    unit: '4W',
    neighborhood: 'Upper East Side',
    city: 'New York',
    state: 'NY',
    postal: '10021',
    lat: 40.7686,
    lng: -73.9673,
    propertyType: 'coop',
    beds: 3,
    baths: 3,
    sqft: 2600,
    yearBuilt: 1928,
    listingType: 'sale',
    status: 'coming_soon',
    priceUsd: 4200000,
    agent: 2,
    photo: 'ues-classic',
    description: 'Classic-six prewar co-op steps from the Park with herringbone floors.',
  },
  {
    address: '300 Central Park West',
    unit: '12C',
    neighborhood: 'Upper West Side',
    city: 'New York',
    state: 'NY',
    postal: '10024',
    lat: 40.7877,
    lng: -73.9707,
    propertyType: 'coop',
    beds: 2,
    baths: 2,
    sqft: 1500,
    yearBuilt: 1930,
    listingType: 'sale',
    status: 'active',
    priceUsd: 2350000,
    agent: 1,
    photo: 'uws-park',
    description: 'Park-view two-bed in a white-glove Art Deco co-op.',
  },
  {
    address: '150 N 5th St',
    unit: '3F',
    neighborhood: 'Williamsburg',
    city: 'Brooklyn',
    state: 'NY',
    postal: '11249',
    lat: 40.7181,
    lng: -73.9578,
    propertyType: 'condo',
    beds: 2,
    baths: 2,
    sqft: 1100,
    yearBuilt: 2018,
    listingType: 'sale',
    status: 'active',
    priceUsd: 1495000,
    agent: 2,
    photo: 'wburg-condo',
    description: 'New-development corner condo with a Manhattan-skyline terrace.',
  },
  {
    address: '47 Bergen St',
    unit: null,
    neighborhood: 'Boerum Hill',
    city: 'Brooklyn',
    state: 'NY',
    postal: '11201',
    lat: 40.6874,
    lng: -73.9903,
    propertyType: 'multi_family',
    beds: 6,
    baths: 4,
    sqft: 3600,
    yearBuilt: 1901,
    listingType: 'sale',
    status: 'active',
    priceUsd: 3195000,
    agent: 0,
    photo: 'boerum-brownstone',
    description: 'Two-family brownstone with owner triplex and garden rental.',
  },
  {
    address: '5 Court Square',
    unit: '2210',
    neighborhood: 'Long Island City',
    city: 'Queens',
    state: 'NY',
    postal: '11101',
    lat: 40.7472,
    lng: -73.9445,
    propertyType: 'condo',
    beds: 1,
    baths: 1,
    sqft: 680,
    yearBuilt: 2016,
    listingType: 'rental',
    status: 'active',
    priceUsd: 4200,
    agent: 1,
    photo: 'lic-rental',
    description: 'Amenity-rich one-bed rental with a 12-minute ride to Midtown.',
  },
  {
    address: '540 W 28th St',
    unit: '8B',
    neighborhood: 'Chelsea',
    city: 'New York',
    state: 'NY',
    postal: '10001',
    lat: 40.7513,
    lng: -74.0043,
    propertyType: 'condo',
    beds: 2,
    baths: 2.5,
    sqft: 1620,
    yearBuilt: 2019,
    listingType: 'rental',
    status: 'active',
    priceUsd: 11500,
    agent: 2,
    photo: 'chelsea-rental',
    description: 'Starchitect condo rental overlooking the High Line.',
  },
  {
    address: '2101 Frederick Douglass Blvd',
    unit: '9A',
    neighborhood: 'Harlem',
    city: 'New York',
    state: 'NY',
    postal: '10026',
    lat: 40.8021,
    lng: -73.9557,
    propertyType: 'condo',
    beds: 2,
    baths: 2,
    sqft: 1200,
    yearBuilt: 2008,
    listingType: 'sale',
    status: 'active',
    priceUsd: 1150000,
    agent: 0,
    photo: 'harlem-condo',
    description: 'Bright corner two-bed with a deeded parking spot.',
  },
  {
    address: '284 5th Ave',
    unit: null,
    neighborhood: 'Park Slope',
    city: 'Brooklyn',
    state: 'NY',
    postal: '11215',
    lat: 40.6725,
    lng: -73.9856,
    propertyType: 'townhouse',
    beds: 4,
    baths: 3.5,
    sqft: 3100,
    yearBuilt: 1910,
    listingType: 'sale',
    status: 'pending',
    priceUsd: 2895000,
    agent: 1,
    photo: 'slope-townhouse',
    description: 'Turn-key single-family limestone off Grand Army Plaza.',
  },
];

async function seedPostgres() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `TRUNCATE leads, saved_searches, users, price_history, media, listings, properties, buildings, agents, offices RESTART IDENTITY CASCADE`,
    );

    const office = await client.query<{ id: string }>(
      `INSERT INTO offices (name, license_number) VALUES ('Finnever Brokerage','NY-10000000') RETURNING id`,
    );
    const officeId = office.rows[0]!.id;

    const agentIds: string[] = [];
    for (const a of AGENTS) {
      const res = await client.query<{ id: string }>(
        `INSERT INTO agents (office_id, full_name, email, phone, license_number, headshot_url, bio)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [
          officeId,
          a.fullName,
          a.email,
          a.phone,
          'NY-' + Math.floor(Math.random() * 9_000_000 + 1_000_000),
          `https://i.pravatar.cc/240?u=${encodeURIComponent(a.email)}`,
          `${a.fullName} sells across NYC's most sought-after neighborhoods.`,
        ],
      );
      agentIds.push(res.rows[0]!.id);
    }

    // One shared SoHo building to demonstrate building -> unit -> listing.
    const building = await client.query<{ id: string }>(
      `INSERT INTO buildings (name, address, city, state, postal_code, geom, year_built, amenities)
       VALUES ('The Broome', '412 Broome St', 'New York', 'NY', '10013',
               ST_SetSRID(ST_MakePoint($1,$2),4326), 1912, ARRAY['doorman','elevator','roof deck'])
       RETURNING id`,
      [-74.0009, 40.7212],
    );
    const broomeId = building.rows[0]!.id;

    const now = Date.now();
    for (const [i, row] of LISTINGS.entries()) {
      const propRes = await client.query<{ id: string }>(
        `INSERT INTO properties
           (building_id, unit, property_type, address, city, state, postal_code, neighborhood, geom, beds, baths, sqft, year_built)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8, ST_SetSRID(ST_MakePoint($9,$10),4326), $11,$12,$13,$14)
         RETURNING id`,
        [
          row.address.startsWith('412 Broome') ? broomeId : null,
          row.unit,
          row.propertyType,
          row.address,
          row.city,
          row.state,
          row.postal,
          row.neighborhood,
          row.lng,
          row.lat,
          row.beds,
          row.baths,
          row.sqft,
          row.yearBuilt,
        ],
      );
      const propertyId = propRes.rows[0]!.id;

      const listedAt = new Date(now - (i + 1) * 3 * 86_400_000).toISOString();
      const dom = (i + 1) * 3;
      const listRes = await client.query<{ id: string }>(
        `INSERT INTO listings
           (property_id, list_agent_id, listing_type, status, list_price, description, listed_at, days_on_market, source_mls, source_key)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'seed',$9)
         RETURNING id`,
        [
          propertyId,
          agentIds[row.agent]!,
          row.listingType,
          row.status,
          row.priceUsd * 100,
          row.description,
          listedAt,
          dom,
          `seed-${i}`,
        ],
      );
      const listingId = listRes.rows[0]!.id;

      for (let m = 0; m < 4; m++) {
        await client.query(
          `INSERT INTO media (listing_id, kind, url, caption, sort_order)
           VALUES ($1,'photo',$2,$3,$4)`,
          [
            listingId,
            `https://picsum.photos/seed/${row.photo}-${m}/1024/768`,
            m === 0 ? row.description : null,
            m,
          ],
        );
      }

      await client.query(
        `INSERT INTO price_history (listing_id, at, event_type, new_price, new_status)
         VALUES ($1,$2,'listed',$3,$4)`,
        [listingId, listedAt, row.priceUsd * 100, row.status],
      );
    }

    await client.query(
      `INSERT INTO users (email, full_name) VALUES ('demo@finnever.example','Demo Buyer')`,
    );

    await client.query('COMMIT');
    console.log(`✓ postgres: ${LISTINGS.length} listings, ${AGENTS.length} agents`);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

function chDate(d: Date): string {
  // 'YYYY-MM-DD HH:MM:SS.mmm' for DateTime64(3)
  return d.toISOString().replace('T', ' ').replace('Z', '');
}

async function seedClickHouse() {
  // Pull the listing ids we just wrote so events reference real listings.
  const { rows } = await pool.query<{ id: string; agent: string }>(
    `SELECT l.id, l.list_agent_id AS agent FROM listings l`,
  );

  const views: Record<string, unknown>[] = [];
  const leadEvents: Record<string, unknown>[] = [];
  const now = Date.now();

  for (const { id, agent } of rows) {
    const viewCount = 40 + Math.floor(Math.random() * 200);
    for (let v = 0; v < viewCount; v++) {
      const daysAgo = Math.random() * 30;
      views.push({
        event_id: randomUUID(),
        listing_id: id,
        session_id: 'sess-' + Math.floor(Math.random() * 5000),
        surface: Math.random() < 0.7 ? 'web' : 'mobile',
        referrer: Math.random() < 0.5 ? 'google' : 'direct',
        occurred_at: chDate(new Date(now - daysAgo * 86_400_000)),
      });
    }
    const leadCount = Math.floor(Math.random() * 6);
    for (let k = 0; k < leadCount; k++) {
      leadEvents.push({
        event_id: randomUUID(),
        lead_id: randomUUID(),
        listing_id: id,
        agent_id: agent,
        event_type: 'captured',
        channel: Math.random() < 0.7 ? 'web' : 'mobile',
        intent: Math.random() < 0.5 ? 'tour' : 'question',
        score: null,
        occurred_at: chDate(new Date(now - Math.random() * 30 * 86_400_000)),
      });
    }
  }

  await clickhouse.insert({
    table: 'finnever_analytics.listing_views',
    values: views,
    format: 'JSONEachRow',
  });
  await clickhouse.insert({
    table: 'finnever_analytics.lead_events',
    values: leadEvents,
    format: 'JSONEachRow',
  });
  console.log(`✓ clickhouse: ${views.length} views, ${leadEvents.length} lead events`);
}

async function main() {
  await seedPostgres();
  try {
    await seedClickHouse();
  } catch (err) {
    console.warn('⚠ clickhouse seed skipped (is it running? `pnpm db:up`):', (err as Error).message);
  }
  await closePool();
  await clickhouse.close();
  console.log('seed: done');
}

main().catch((err) => {
  console.error('seed failed:', err);
  process.exit(1);
});
