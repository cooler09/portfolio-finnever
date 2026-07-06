# Feature 10 — MLS-style ingestion + dedup (entity resolution)

**Goal:** Implement `POST /ingest/mls` so it consumes a RESO-style Property feed, normalizes each record to the Finnever domain, dedups against existing inventory, and **upserts canonical listings** — creating brand-new ones, reconciling near-duplicates, and emitting the right change events.
**Difficulty:** Advanced
**Primary skill:** Data pipeline + entity resolution (blocking, fuzzy matching, idempotent upserts).

---

## Why this matters

No portal types its inventory in by hand. Finnever — like StreetEasy, Zillow, Compass, Serhant — is fed by **MLS and syndication feeds**, and the same unit shows up **many times from many sources** in slightly different shapes: "412 Broome St, 5A" from the listing brokerage, "412 Broome Street, Unit 5A" from a syndicator, each with its own price snapshot and its own idea of whether the unit is still for sale.

The job that separates a demo from a real proptech backend is **entity resolution**: deciding that two records are the *same property* and collapsing them to one canonical listing, instead of showing the user three copies of the same apartment at three prices. Get it wrong in the "merge too aggressively" direction and you hide real distinct units; wrong the other way and you flood the map with duplicates. Zillow literally holds patents on duplicate-listing suppression — this is a competitive surface, not a footnote.

The second half is **trust**: a listing that says **Active** but is really **Sold** is the number-one complaint about real-estate sites. Ingestion is where you enforce **status freshness**, carry **provenance** so you can explain where every field came from, and make the whole thing **idempotent** so re-running yesterday's feed changes nothing.

---

## Where in the code

- **`apps/api/src/routes/ingest.ts`** — today `POST /mls` returns `501` via `notImplemented(...)`. This is the whole feature's home. It already imports the Hono router; you add the handler body.
- **`infra/sample-feed.json`** — a mock **RESO Web API `Property` resource** payload: `{ "value": [ ... ] }`. Three records, RESO Data Dictionary-ish field names:
  - `RLS-99001` — 77 Charlton St 9C, `Active`, Condominium → **brand new**.
  - `RLS-99002` — 1 Gramercy Park W 6, `ComingSoon`, Cooperative → **brand new**.
  - `SYND-42217` — "412 Broome **Street, Unit 5A**", `Active`, `ListPrice 2650000` → **near-duplicate** of the seeded **412 Broome St 5A** (source `('seed','seed-0')`, currently `2,695,000 USD`). Same property, different address format, a *lower* price, from a different source. Your pipeline must **reconcile**, not insert a second listing.
- **`infra/postgres/01_schema.sql`** — `listings` carries provenance (`source_mls`, `source_key`, `last_modified`, `ingested_at`) with **`UNIQUE (source_mls, source_key)`**; `properties.geom geometry(Point,4326)` with GiST index `properties_geom_gix` and a trigram index `properties_address_trgm` on `address`; append-only `price_history (event_type, old_price, new_price, old_status, new_status)`.
- **`packages/types/src/events.ts`** — `listing.created {listingId, propertyId}`, `listing.price_changed {listingId, oldPrice, newPrice}`, `listing.status_changed {listingId, oldStatus, newStatus}`. Prices are **integer cents**.
- **`apps/api/src/events/bus.ts`** — `makeEvent(type, key, data)` + `bus.publish(...)`. `apps/api/src/events/handlers.ts` already subscribes `listing.created` (Feature 08 saved-search matcher).
- **`apps/api/src/lib/listing-repo.ts`** — the `ListingDetail` read model + the `add('$?', value)` parameterized-clause pattern to mirror. `apps/api/src/db/postgres.ts` exposes `query(sql, args)`.

You touch **only `apps/api/src/routes/ingest.ts`** (optionally a small `apps/api/src/lib/ingest-*.ts` helper if you want the normalizer/matcher out of the route). Do not add DDL — the provenance columns and unique constraint already exist.

---

## Build it

### 1. Read the feed and validate the envelope

RESO Web API returns OData: `{ "@odata.context": ..., "value": [ record, ... ] }`. Accept the array either as the POST body or by reading `infra/sample-feed.json` when the body is empty (handy for a curl smoke test).

```ts
const body = await c.req.json().catch(() => null);
const feed = Array.isArray(body?.value) ? body.value : /* fallback: read sample-feed.json */;
if (!feed) return badRequest(c, 'expected a RESO feed { value: [...] }');
```

### 2. Normalize each RESO record → Finnever domain

Map the Data Dictionary names to your columns. Keep the mapping tables explicit — this is exactly what a real "vendor adapter" looks like, one per feed source.

```ts
const STATUS: Record<string, ListingStatus> = {
  Active: 'active', ComingSoon: 'coming_soon', Pending: 'pending',
  ActiveUnderContract: 'contingent', Closed: 'sold', Withdrawn: 'withdrawn',
  Expired: 'expired', Canceled: 'off_market',
};
const SUBTYPE: Record<string, PropertyType> = {
  Condominium: 'condo', Cooperative: 'coop', Townhouse: 'townhouse',
  SingleFamilyResidence: 'single_family', MultiFamily: 'multi_family',
};

const priceCents = Math.round(rec.ListPrice * 100);        // RESO ListPrice is dollars
const { address, unit } = parseAddress(rec.UnparsedAddress); // "412 Broome Street, Unit 5A" -> {address:'412 Broome St', unit:'5A'}
```

`parseAddress` is the fiddly bit: split off the `Apt`/`Unit`/`#` token, strip the city/state/zip tail, then **normalize** street types (`Street→St`, `Avenue→Ave`), lowercase, collapse whitespace. Produce two things: the *display* address and a **`normAddr`** you match on.

```ts
const normAddr = `${streetNorm(address)}|${(unit ?? '').toLowerCase().replace(/[^a-z0-9]/g,'')}`;
// "412 broome st|5a"  — same for both the seed and the syndicator record
```

Map the rest: `Latitude/Longitude` → the geom point, `PublicRemarks` → `description`, `ListAgentFullName` → resolve to an `agents.id` (match on name; fall back to a house account so a bad agent name never drops a listing).

### 3. Entity resolution — block, then score

Never fuzzy-compare every new record against every existing property — that's O(n·m). **Block** first: compute a coarse key and only compare within the same bucket. A geohash cell + the normalized street is a great blocking key.

```sql
-- Candidates: same ~150m geohash cell AND trigram-similar address.
SELECT p.id AS property_id, l.id AS listing_id, l.list_price, l.status,
       p.beds, p.baths, ST_Y(p.geom) lat, ST_X(p.geom) lng
FROM properties p JOIN listings l ON l.property_id = p.id
WHERE substr(ST_GeoHash(p.geom), 1, 6) = substr(ST_GeoHash(ST_SetSRID(ST_MakePoint($1,$2),4326)),1,6)
  AND p.unit IS NOT DISTINCT FROM $3
  AND similarity(p.address, $4) > 0.4;   -- pg_trgm, uses properties_address_trgm
```

Then **score** each candidate and take the best above a threshold — a small weighted sum, not ML:

```ts
function matchScore(cand, rec): number {
  let s = 0;
  s += 0.45 * jaroWinkler(cand.normAddr, rec.normAddr);       // address is the strongest signal
  s += 0.20 * (metersBetween(cand, rec) < 25 ? 1 : 0);        // coords within a few meters
  s += 0.20 * (cand.beds === rec.beds && Math.abs(cand.baths - rec.baths) < 0.5 ? 1 : 0);
  s += 0.15 * (Math.abs(cand.price - rec.price) / Math.max(cand.price, rec.price) < 0.1 ? 1 : 0);
  return s; // >= 0.85 => same property (high confidence); 0.6–0.85 => review queue; below => new
}
```

For `SYND-42217`: same geohash cell, `normAddr` `412 broome st|5a` on both, coords identical, 2/2 beds/baths, price within 2% → score well above threshold → **matched to the seeded property**.

### 4. Decide: create · reconcile · review

```
best match confidence >= HIGH   -> reconcile onto the existing property/listing
                 MID..HIGH      -> upsert but flag for human review (don't silently merge)
                 < MID          -> brand-new property + listing
```

**Idempotency first.** Before entity resolution, honor the natural key: if a listing already exists for **this exact `(source_mls, source_key)`**, this is a re-delivery of the *same source record* — update in place. The `UNIQUE (source_mls, source_key)` constraint lets Postgres do it atomically:

```sql
INSERT INTO listings (property_id, list_agent_id, listing_type, status, list_price,
                      description, source_mls, source_key, last_modified, ingested_at)
VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9, now())
ON CONFLICT (source_mls, source_key) DO UPDATE
  SET status = EXCLUDED.status,
      list_price = EXCLUDED.list_price,
      last_modified = EXCLUDED.last_modified,
      ingested_at = now()
RETURNING id, (xmax = 0) AS inserted;   -- xmax=0 => this was an INSERT, not an UPDATE
```

But `SYND-42217` has a *different* natural key from the seed (`SYND` vs `seed`), so the unique constraint alone won't catch it — that's the whole reason you need step 3. When entity resolution says "same property," **do not insert a new property**. Reconcile onto the existing listing: compare incoming price/status to current, and only write on an actual change.

```ts
if (incoming.priceCents !== current.list_price) {
  await query(`UPDATE listings SET list_price=$1, last_modified=$2 WHERE id=$3`,
              [incoming.priceCents, incoming.lastModified, current.id]);
  await query(`INSERT INTO price_history (listing_id, event_type, old_price, new_price)
               VALUES ($1,'price_change',$2,$3)`, [current.id, current.list_price, incoming.priceCents]);
  await bus.publish(makeEvent('listing.price_changed', current.id,
    { listingId: current.id, oldPrice: current.list_price, newPrice: incoming.priceCents }));
}
```

Do the symmetric thing for status (append a `status_change` row, publish `listing.status_changed`). **Status freshness is the point**: if the feed says `Closed`/`sold` and your row says `active`, flip it and emit — a stale Active is the #1 trust failure.

### 5. Emit the right events, wrap in a transaction

- New property + listing → `listing.created {listingId, propertyId}`.
- Reconciled price delta → `listing.price_changed`.
- Reconciled status delta → `listing.status_changed`.
- No delta → **emit nothing** (a no-op re-ingest must be silent — that's how you know idempotency works).

Run each record in a transaction so a mid-record failure can't leave a property without its listing, and **publish events after commit** (never emit for a change that rolled back). Return a per-record summary so the run is auditable:

```ts
return c.json({
  processed: feed.length,
  created: created.length,      // ['RLS-99001','RLS-99002']
  reconciled: reconciled.length,// ['SYND-42217' -> matched 412 Broome 5A]
  review: review.length,
  events: emitted,              // ['listing.created', 'listing.created', 'listing.price_changed']
});
```

### 6. Provenance & fair housing (say these out loud)

- **Provenance**: every write records `source_mls`, `source_key`, the feed's `ModificationTimestamp` → `last_modified`, and `ingested_at = now()`. `last_modified` is your **last-writer-wins** guard: discard a record older than what you have.
- **Fair housing**: `PublicRemarks` is free text from an outside broker. Before it becomes `description`, it should pass a **fair-housing filter** (no "no kids," "ideal for a Christian family," steering language). Note the hook here even if the filter itself is Feature 04/06 territory.

---

## Acceptance criteria

Assumes the API is up on `:8787` with the NYC seed loaded (two 412 Broome listings, 5A and 7B).

**Baseline — one 412 Broome 5A at 2,695,000 before ingest:**

```bash
curl -s 'http://localhost:8787/listings?q=412%20Broome' \
  | jq '[.results[] | select(.property.unit=="5A") | {unit:.property.unit, price:.listPrice}]'
# Expect: exactly one 5A, listPrice 269500000 (cents)
```

**Ingest the feed:**

```bash
curl -s -X POST http://localhost:8787/ingest/mls \
  -H 'content-type: application/json' \
  --data-binary @infra/sample-feed.json | jq
# Expect: {"processed":3,"created":["RLS-99001","RLS-99002"],
#          "reconciled":["SYND-42217"], "review":[],
#          "events":["listing.created","listing.created","listing.price_changed"]}
```

**Two brand-new listings appeared (Charlton, Gramercy):**

```bash
curl -s 'http://localhost:8787/listings?q=Charlton' | jq '.results[0].property.address'   # "77 Charlton St"
curl -s 'http://localhost:8787/listings?q=Gramercy' | jq '.results[0].status'              # "coming_soon"
```

**The duplicate was reconciled — still exactly ONE 412 Broome 5A, price updated:**

```bash
curl -s 'http://localhost:8787/listings?q=412%20Broome' \
  | jq '[.results[] | select(.property.unit=="5A")] | length'          # Expect: 1  (not 2)
curl -s 'http://localhost:8787/listings?q=412%20Broome' \
  | jq '[.results[] | select(.property.unit=="5A") | .listPrice][0]'   # Expect: 265000000 (was 269500000)
```

**Price history got an append (psql):**

```sql
SELECT event_type, old_price, new_price
FROM price_history ph JOIN listings l ON l.id = ph.listing_id
JOIN properties p ON p.id = l.property_id
WHERE p.address = '412 Broome St' AND p.unit = '5A'
ORDER BY ph.at DESC LIMIT 1;
-- Expect: price_change | 269500000 | 265000000
```

**Idempotent — re-POST the same feed changes nothing:**

```bash
curl -s -X POST http://localhost:8787/ingest/mls --data-binary @infra/sample-feed.json | jq
# Expect: created:[], reconciled:[] (price already 265000000), events:[]
# And still exactly one 5A, still two total 412 Broome listings.
```

**Events fired** — the API log shows `[event] listing.created ...` twice and `[event] listing.price_changed ...` once on the first run, nothing on the second.

---

## Stretch goals

- **Confidence tiers + review queue**: persist mid-confidence matches (0.6–0.85) to a `dedup_review` table instead of auto-merging; expose them for a human to accept/reject.
- **Photo dedup**: hash `Media` URLs / perceptual-hash images so the same photo set across feeds collapses too.
- **Delta feeds & tombstones**: honor RESO `EntityEvent`/replication so a record that *disappears* from the feed flips the listing to `off_market` (the hardest freshness case).
- **Blocking upgrade**: swap the geohash+trigram block for a proper canopy/MinHash-LSH blocker and measure pairwise-comparison reduction.
- **Last-writer-wins hardening**: reject out-of-order deliveries using `last_modified` and the event `version` field.
- **Fair-housing gate**: run `PublicRemarks` through a Claude Haiku classifier before persisting as `description`.

---

## Interview talking points

- **Property vs listing, carried by provenance**: the physical asset is durable; the *offering* is what a feed describes. Modeling them separately + stamping `(source_mls, source_key, last_modified)` is what lets me merge the same unit across feeds and still explain where every field came from.
- **Blocking → fuzzy match → confidence scoring**: I never do O(n²) comparisons — a geohash+normalized-address block shrinks the candidate set, then a weighted score (address similarity, coordinate proximity, beds/baths, price) with tiered thresholds decides same/new/review. Duplicate suppression is a real competitive surface (Zillow patents).
- **Idempotent upserts**: `UNIQUE (source_mls, source_key)` + `ON CONFLICT DO UPDATE` makes re-running a feed a no-op; I emit change events only on an *actual* delta, post-commit.
- **RESO Web API, not RETS**: RETS support ended **Dec 31, 2024** — dead. The modern transport is the **RESO Web API** (REST + OData + JSON + OAuth2) against the **RESO Data Dictionary**, with **webhooks / EntityEvent** for push instead of polling.
- **Status freshness SLAs**: a stale `Active` that's really `Sold` is the top trust complaint — ingestion is where I enforce freshness, flip status, and fan out `listing.status_changed`.
- **Fair housing on free-text remarks**: `PublicRemarks` is untrusted third-party copy; it passes a fair-housing filter before it becomes user-visible `description`.
