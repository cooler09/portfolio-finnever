# Feature 08 — Saved Searches + Notifications (Standing Queries)

**Goal:** Persist a user's saved search, then — whenever a new listing appears — notify every user whose saved criteria that listing satisfies.
**Difficulty:** Core
**Primary skill:** Reverse-query matching + event fan-out (the inverse of ad-hoc search).

---

## Why this matters

Ordinary search is a *forward* query: the user hands you criteria, you scan many listings and return the matches. A saved search flips that around into a **standing query** (a.k.a. continuous / reverse query): the criteria are stored, and now a stream of *new listings* flows past — for each one you must find which stored queries it satisfies. That inversion is the whole feature, and it's a genuinely different problem shape.

For Finnever it's also the retention engine. NYC inventory moves fast; a buyer who saved "West Village, sale, 3+ beds, under $4M" wants the alert within minutes of a matching listing going live, not on their next idle visit to the site. "New listing matches your search" is one of the highest-converting emails a real-estate portal sends, and it's what turns a one-time visitor into a returning, leadable user. This is the same standing-query machinery behind Zillow saved-search alerts and StreetEasy's "notify me."

The interview angle is that you recognize this as the reverse-search / percolator pattern and can talk about how it scales: evaluating N stored queries against each new document is fine at hundreds of saved searches, but at millions you reach for a **percolator index** (Elasticsearch's `percolate` query — you index the *queries* and run the *document* against them). You also need to talk about **fan-out, dedup, and cadence**: one listing can hit many users, the same user must not be paged twice, and not everyone wants an instant ping — some want a daily or weekly digest.

---

## Where in the code

- **`apps/api/src/routes/saved-searches.ts`** — CRUD, all three `501` today:
  ```ts
  savedSearches.post('/', (c) => notImplemented(c, 'create saved search (Feature 08)', DOC));
  savedSearches.get('/', (c) => notImplemented(c, 'list saved searches (Feature 08)', DOC));
  savedSearches.delete('/:id', (c) => notImplemented(c, 'delete saved search (Feature 08)', DOC));
  ```
- **`apps/api/src/events/handlers.ts`** — the matcher's trigger, a no-op subscriber:
  ```ts
  // Feature 08 — Saved-search matcher. On a new listing, re-evaluate standing queries.
  bus.subscribe('listing.created', () => {
    // docs/features/08-saved-search-notifications.md
  });
  ```
- **`infra/postgres/01_schema.sql`** — the `saved_searches` table already exists:
  ```sql
  CREATE TABLE saved_searches (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    criteria JSONB NOT NULL,          -- SavedSearchCriteria (see @finnever/types)
    cadence TEXT NOT NULL DEFAULT 'instant',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  ```
- **`@finnever/types`** — `SavedSearchCriteria` is the JSONB payload contract:
  `q`, `listingType`, `propertyTypes[]`, `minPrice`/`maxPrice` (cents), `minBeds`, `minBaths`, `neighborhoods[]`, and a drawn-map `polygon` (`[[lng,lat], …]`). `SavedSearch` adds `cadence: 'instant' | 'daily' | 'weekly'`.
- **`apps/api/src/db/postgres.js`** — `query(sql, params)`, the same helper the working `leads` route uses.
- **`apps/api/src/events/bus.ts`** — `makeEvent` + `bus.subscribe/publish`. Handlers are failure-isolated (a throw is caught, it won't take down the publisher).
- **Feature 01** — the PostGIS polygon predicate you'll reuse for `criteria.polygon` (`properties.geom` is `geometry(Point,4326)`, GiST-indexed as `properties_geom_gix`).

The `listing.created` event carries only `{ listingId, propertyId }`, so the matcher must load the listing itself.

---

## Build it

### 1. CRUD — store criteria as validated JSONB

Validate the body with the `SavedSearchCriteria` zod schema *before* it hits the DB, so garbage never lands in the JSONB column. Until real auth exists, take `userId` from the body (a stretch goal swaps in the authenticated user).

```ts
import { SavedSearchCriteria } from '@finnever/types';

const CreateSavedSearch = z.object({
  userId: z.string().uuid(),
  name: z.string().min(1),
  criteria: SavedSearchCriteria,
  cadence: z.enum(['instant', 'daily', 'weekly']).default('instant'),
});

savedSearches.post('/', async (c) => {
  const parsed = CreateSavedSearch.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return badRequest(c, 'invalid saved search', parsed.error.flatten());
  const s = parsed.data;
  const res = await query<{ id: string }>(
    `INSERT INTO saved_searches (user_id, name, criteria, cadence)
     VALUES ($1, $2, $3, $4) RETURNING id`,
    [s.userId, s.name, JSON.stringify(s.criteria), s.cadence], // JSONB param
  );
  return c.json({ id: res.rows[0]!.id }, 201);
});
```

`GET /?userId=…` returns that user's searches; `DELETE /:id` removes one (`ON DELETE CASCADE` from `users` handles account deletion). Parse `criteria` back through `SavedSearchCriteria` on read so the API always emits a shape the client can trust.

### 2. The matcher — pick a strategy

You have one new listing and a set of standing queries. Two ways to test them:

**(a) Push the predicate down to SQL (recommended here).** For each saved search, compile its `criteria` into a `WHERE` clause and ask Postgres "does *this one* listing satisfy it?". Reuse your Feature 01 filter builder verbatim — it already knows how to turn criteria into SQL, including the PostGIS geometry. Constrain the scan to the single new listing id so each check is an index lookup, not a table scan:

```ts
// Reuse Feature 01's compiler: criteria -> (whereSql, params).
const { whereSql, params } = buildListingWhere(criteria); // e.g. "p.beds >= $2 AND l.list_price <= $3 ..."
const hit = await query(
  `SELECT 1
     FROM listings l
     JOIN properties p ON p.id = l.property_id
    WHERE l.id = $1 AND ${whereSql}
    LIMIT 1`,
  [listingId, ...params],
);
const matches = hit.rowCount === 1;
```

The `polygon` clause is the same geo predicate as drawn-area search — close the ring (first point == last) and test containment:

```sql
-- criteria.polygon -> "lng lat, lng lat, …" WKT ring
AND ST_Contains(
      ST_SetSRID(ST_GeomFromText('POLYGON((' || $poly || '))'), 4326),
      p.geom
    )
```

**(b) In-memory percolation.** Load the new listing once into a plain object and test each `criteria` with a TS predicate function (`beds >= minBeds`, `listPrice <= maxPrice`, point-in-polygon via a ray-cast, etc.). Simpler to unit-test, no per-check round-trip — but you re-implement the geo math yourself and it doesn't ride the GiST index. Fine at this scale; strategy (a) is closer to how a real system pushes work into the store.

Either way, batch the candidate set: `SELECT id, user_id, criteria, cadence FROM saved_searches` (later: only searches whose cheap bounds could possibly overlap the listing), then evaluate each.

### 3. Wire the subscriber

```ts
bus.subscribe('listing.created', async (e) => {
  if (e.type !== 'listing.created') return;          // narrow the union
  const listing = await getListing(e.data.listingId);
  if (!listing || listing.status !== 'active') return;
  const searches = await loadSavedSearches();
  const matched = [];
  for (const s of searches) {
    if (await matches(listing, s.criteria)) matched.push(s);
  }
  await notify(listing, matched);
});
```

### 4. Fan-out, dedup, and cadence

- **Fan-out:** one listing → many matched searches → many users. Join through to `users` to get the email/recipient.
- **Dedup:** a user may own several searches that all match the same listing — collapse to **one notification per (user, listing)**. And because at-least-once delivery means `listing.created` can replay, persist what you've already sent so a redelivery is a no-op:
  ```sql
  CREATE TABLE saved_search_matches (
    saved_search_id UUID NOT NULL REFERENCES saved_searches(id) ON DELETE CASCADE,
    listing_id      UUID NOT NULL REFERENCES listings(id),
    notified_at     TIMESTAMPTZ,
    PRIMARY KEY (saved_search_id, listing_id)   -- idempotency key
  );
  ```
  `INSERT … ON CONFLICT DO NOTHING` — if the row already existed, you've handled this pair before.
- **Cadence:** `instant` searches fire immediately; `daily`/`weekly` searches only *record* the match now (rows with `notified_at IS NULL`) and a scheduled digest job later rolls them up into one email per user and stamps `notified_at`:
  ```sql
  -- digest job: batch pending matches per user, oldest first
  SELECT s.user_id, u.email, m.listing_id
    FROM saved_search_matches m
    JOIN saved_searches s ON s.id = m.saved_search_id
    JOIN users u ON u.id = s.user_id
   WHERE m.notified_at IS NULL AND s.cadence = 'daily';
  ```

### 5. Delivery (stub now)

Notification transport is out of scope — start with a logged email stub so the whole pipeline is observable end-to-end, and leave a seam for real delivery / push:

```ts
async function sendEmail(to: string, listing: ListingDetail) {
  console.log(`[notify] → ${to}: new match "${listing.address}" $${listing.listPrice / 100}`);
  // TODO: real transport (Resend/SES) or push via Feature 09 (Expo).
}
```

Optionally publish a `listing.saved`-style event so other consumers (the mobile app's push channel in Feature 09) can react without this handler knowing about them.

---

## Acceptance criteria

1. **Create a saved search** (West Village, sale, 3+ beds):
   ```bash
   SSID=$(curl -s -XPOST localhost:8787/saved-searches -H 'content-type: application/json' -d '{
     "userId":"<real-user-id>", "name":"WV 3BR",
     "criteria":{"listingType":"sale","minBeds":3,"neighborhoods":["West Village"]},
     "cadence":"instant"
   }' | jq -r .id)
   ```
2. **List it back** — `curl -s "localhost:8787/saved-searches?userId=<real-user-id>" | jq` returns the search with `criteria` intact.
3. **A matching listing fires a notification.** Ingest/create an active West Village 3-bed sale listing (Feature 10 `POST /ingest/mls`, or insert directly and publish `listing.created`). The observability logger and your stub print:
   ```
   [event] listing.created key=<listingId> v0
   [notify] → user@example.com: new match "12 Bank St #3" $3950000
   ```
4. **A non-matching listing fires nothing.** Create an active *Harlem 1-bed rental* → `listing.created` logs, but **no `[notify]` line** appears.
5. **Dedup / replay-safe.** Re-publish `listing.created` for the same matching listing → no second notification; the `saved_search_matches` row already exists:
   ```sql
   SELECT count(*) FROM saved_search_matches WHERE listing_id = '<listingId>'; -- 1
   ```
6. **Cadence.** A `daily` search's match lands as a row with `notified_at IS NULL` and does **not** send instantly; the digest job flushes and stamps it.

---

## Stretch goals

- **Bounds pre-filter:** before compiling each criteria to SQL, skip searches whose `minPrice/maxPrice` or neighborhood set obviously can't contain the listing — cuts the candidate set cheaply.
- **Percolator-for-real:** index the saved searches in Elasticsearch/OpenSearch and use a `percolate` query so match evaluation is one call regardless of query count. Discuss the crossover point where you'd migrate.
- **Match-quality ranking** in the digest (price delta vs the search's midpoint, freshness) so the email leads with the best hit.
- **Also fire on `listing.price_changed`:** a price cut can newly satisfy a `maxPrice` bound — treat that as a match event too.
- **Unsubscribe + frequency capping** per user so a hot new building doesn't blast someone ten times.
- **Auth:** replace body `userId` with the authenticated user and scope `GET`/`DELETE` to the owner.

---

## Interview talking points

- **Standing/reverse queries invert search.** Ad-hoc search runs one query over many docs; a saved search runs many stored queries over each new doc. Naming that inversion — and that it's the percolator pattern — is the signal.
- **Percolator indexes are the specialized tool at scale.** Evaluating N queries per listing is fine at hundreds; at millions you index the queries and percolate the document. Know where the crossover sits.
- **Reuse the geo predicate.** The saved-search polygon match is the *same* PostGIS containment as drawn-area search (Feature 01) — one filter compiler, two callers (forward search and reverse match).
- **Fan-out needs dedup and idempotency.** One listing hits many users; at-least-once delivery means events replay. A `(saved_search_id, listing_id)` unique key makes both "same user, many searches" and "redelivered event" no-ops.
- **Cadence is a batching decision.** Instant fires on the event; daily/weekly only records the match and a scheduled job rolls up one digest per user — the same tradeoff as any real-time-vs-batch notification system.
- **Delivery is a swappable seam.** Log stub today, email/push tomorrow (Feature 09) — the matcher shouldn't care what the transport is.
