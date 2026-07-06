# Feature 01 — Geospatial search with Postgres + PostGIS

**Goal:** Implement `GET /search` so it filters listings by map viewport (`bbox`), radius (`near` + `radiusKm`), and drawn `polygon` against `properties.geom`, returns facet counts for the filter sidebar, and add a `GET /search/clusters` aggregation for zoomed-out maps.
**Difficulty:** Core
**Primary skill:** Postgres depth (spatial types, the GiST index, geography casts) — the emphasized skill for this repo.

---

## Why this matters

Every real-estate portal is, underneath the photos, a **map query engine**. On Finnever the single most-run query is "show me the active listings the user can currently see on the map, filtered by their sidebar." Serhant, StreetEasy, Zillow, Compass — they all live and die on this being correct and fast.

Three interview-classic shapes of the same problem:

- **Bounding box** — the map viewport as the user pans/zooms (`geo_bounding_box` in Elasticsearch terms).
- **Radius** — "within 2 km of this subway stop / this pin" (`geo_distance`).
- **Polygon** — a hand-drawn neighborhood boundary or a school district (`geo_polygon` / `geo_shape`).

Getting this right in Postgres/PostGIS first — before reaching for a search cluster — is exactly the judgment call interviewers probe: *do you actually need Elasticsearch, or is a GiST index on a geometry column enough?* For Finnever's data size, PostGIS **is** enough, and knowing why is the point.

---

## Where in the code

- **`apps/api/src/routes/search.ts`** — today `GET /` parses `SearchQuery`, then falls back to `listListings(...)` (the non-geo repo function), **ignoring** `bbox` / `near` / `polygon`. It sets a tell-tale header:
  ```ts
  c.header('x-finnever-geo', usingGeo ? 'ignored-todo-feature-01' : 'not-requested');
  ```
  `GET /clusters` returns `501`.
- **`apps/api/src/lib/listing-repo.ts`** — `listListings(params)` builds a parameterized `WHERE` from the non-spatial filters (listingType, propertyType, price, beds, baths, neighborhood, `q`) using the `add('clause $?', value)` helper, then runs a `count(*)` + a `SELECT ... LIMIT/OFFSET`. This is where you add spatial predicates and facets, reusing that `SELECT` join.
- **`packages/types/src/search.ts`** — `SearchQuery` already coerces `bbox` (`"minLng,minLat,maxLng,maxLat"`), `near` (`"lng,lat"`), and `radiusKm`. `SearchResults` has an optional `facets: { propertyType, listingType }`. `MapCluster` is `{ geohash, lat, lng, count }`. **Note:** `polygon` is not in the zod schema — the route reads it raw via `c.req.query('polygon')` as a GeoJSON string. Keep that pattern (or extend the schema; that touches `@finnever/types`, so scope it deliberately).
- **`infra/postgres/01_schema.sql`** — `properties.geom geometry(Point, 4326)` with `CREATE INDEX properties_geom_gix ON properties USING GIST (geom)` already exists. You do not add DDL for this feature.

---

## Build it

### 1. Extend the repo with spatial predicates

Add an optional `geo` shape to `ListListingsParams` and push a PostGIS clause into the same `where[]` array so it composes with the existing filters. Keep everything parameterized — never string-concat coordinates.

```ts
type GeoFilter =
  | { kind: 'bbox'; minLng: number; minLat: number; maxLng: number; maxLat: number }
  | { kind: 'radius'; lng: number; lat: number; meters: number }
  | { kind: 'polygon'; geojson: string }; // a GeoJSON Polygon string
```

**Bounding box** — use the `&&` bbox-overlap operator so the GiST index is used directly. `ST_MakeEnvelope` builds the viewport rectangle:

```sql
-- args: $n..$n+3 = minLng, minLat, maxLng, maxLat
ST_MakeEnvelope($1, $2, $3, $4, 4326) && p.geom
```

`&&` is an index-friendly bounding-box test — for points it is exact enough that you rarely need a refine step. (For polygons you would follow with `ST_Contains` to refine; see below.)

**Radius** — cast to `geography` so the distance is true meters on the spheroid, not degrees. `ST_DWithin` on geography is index-assisted:

```sql
-- args: lng, lat, radiusMeters  (radiusKm * 1000)
ST_DWithin(
  p.geom::geography,
  ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography,
  $3
)
```

**Polygon** — parse the drawn shape from GeoJSON and test containment. Refine after the index does the coarse `&&` pass:

```sql
-- arg: a GeoJSON Polygon string, e.g. {"type":"Polygon","coordinates":[[[lng,lat],...]]}
ST_Contains(
  ST_SetSRID(ST_GeomFromGeoJSON($1), 4326),
  p.geom
)
```

If the client sends a ring of coordinates instead of GeoJSON, `ST_MakePolygon(ST_MakeLine(ARRAY[...]))` is the alternative constructor — remember a ring must be closed (first point == last point).

### 2. Compose with the non-spatial filters

The elegance here is that a spatial predicate is *just another `WHERE` clause*. Feed it through the same `add()` helper the repo already uses:

```ts
if (geo?.kind === 'bbox') {
  add('ST_MakeEnvelope($?, $?, $?, $?, 4326) && p.geom',
      /* four coords — extend `add` or push args + placeholders */);
}
```

`add()` today takes a single value; a clause with four bind params needs a small tweak (accept `...values` and replace successive `$?`). That refactor is part of the exercise — keep it parameterized.

### 3. Return facet counts

The sidebar shows "Condo (42) · Co-op (11)". Compute these over the **filtered set minus the facet's own dimension** (or, simpler for v1, over the current `WHERE`). One grouped query per facet dimension, reusing the same `whereSql`/`args`:

```sql
SELECT p.property_type AS key, count(*)::int AS n
FROM listings l JOIN properties p ON p.id = l.property_id
${whereSql}
GROUP BY p.property_type;
```

Shape the two result sets into `facets: { propertyType: {...}, listingType: {...} }` and attach to the `SearchResults` payload.

### 4. Wire the route

In `search.ts`, translate the parsed query into a `GeoFilter`, call the extended repo, and **fix the header** — it must no longer say `ignored-todo-feature-01`:

```ts
const geo = q.bbox ? toBbox(q.bbox)
  : (q.near && q.radiusKm) ? toRadius(q.near, q.radiusKm)
  : polygonStr ? { kind: 'polygon', geojson: polygonStr }
  : undefined;

c.header('x-finnever-geo', geo ? `applied:${geo.kind}` : 'not-requested');
return c.json({ results, page: q.page, pageSize: q.pageSize, total, facets });
```

Validate `bbox`/`near` numerically after the regex (min < max, lat in [-90,90], lng in [-180,180]) and `400` on garbage.

### 5. Clusters for zoomed-out maps

At city zoom you do not return 5,000 pins — you return counts per grid cell. Two idiomatic PostGIS approaches:

```sql
-- (a) ST_SnapToGrid: bucket points to a lng/lat grid, count per cell
SELECT ST_X(cell) AS lng, ST_Y(cell) AS lat, count(*)::int AS n
FROM (
  SELECT ST_SnapToGrid(p.geom, $1) AS cell   -- $1 = cell size in degrees, from zoom
  FROM listings l JOIN properties p ON p.id = l.property_id
  ${whereSql}
) g
GROUP BY cell;
```

```sql
-- (b) ST_GeoHash prefix: group by the first N chars, N chosen by zoom level
SELECT substr(ST_GeoHash(p.geom), 1, $1) AS geohash, count(*)::int AS n,
       avg(ST_Y(p.geom)) AS lat, avg(ST_X(p.geom)) AS lng
FROM listings l JOIN properties p ON p.id = l.property_id
${whereSql}
GROUP BY 1;
```

Map rows to `MapCluster[]` (`{ geohash, lat, lng, count }`). Approach (b) matches the `geohash` field in the type; the grid cell size / geohash length is a function of the requested zoom (pass it as a query param, default sane).

### 6. Scale note (say this out loud in the interview)

The GiST index makes all of the above sub-100ms at Finnever's scale. At **real** scale (millions of listings, autocomplete, relevance ranking, typo tolerance) you would move `/search` onto a **denormalized Elasticsearch/OpenSearch read model** fed by **CDC** off Postgres (Debezium → the event bus → an indexer). That search index is an **eventually-consistent read model**; Postgres stays the **system of record**. You accept a few seconds of staleness on the map in exchange for relevance + horizontal scale.

---

## Acceptance criteria

Assumes the API is up on `:8787` with the NYC seed loaded.

**Bounding box — Manhattan only.** A tight Manhattan viewport returns only listings inside it, and the header flips:

```bash
curl -si 'http://localhost:8787/search?bbox=-74.02,40.70,-73.95,40.80' | tee /dev/stderr | head
# Expect: HTTP/1.1 200
#         x-finnever-geo: applied:bbox        (NOT "ignored-todo-feature-01")
# Body: every results[].property.geo has lng in [-74.02,-73.95] and lat in [40.70,40.80]
```

Verify nothing outside leaks in:

```bash
curl -s 'http://localhost:8787/search?bbox=-74.02,40.70,-73.95,40.80' \
  | jq '[.results[].property.geo] | all(.lng > -74.02 and .lng < -73.95 and .lat > 40.70 and .lat < 40.80)'
# Expect: true
```

A viewport over open water / New Jersey returns zero:

```bash
curl -s 'http://localhost:8787/search?bbox=-74.30,40.60,-74.20,40.70' | jq '.total'
# Expect: 0
```

**Radius.** ~1.5 km around a Midtown point returns a strict subset of a 10 km search:

```bash
curl -s 'http://localhost:8787/search?near=-73.98,40.75&radiusKm=1.5' | jq '.total'
curl -s 'http://localhost:8787/search?near=-73.98,40.75&radiusKm=10'  | jq '.total'
# Expect: first <= second, and both > 0
```

**Polygon.** A GeoJSON triangle over lower Manhattan filters to points inside it:

```bash
curl -s 'http://localhost:8787/search' \
  --data-urlencode 'polygon={"type":"Polygon","coordinates":[[[-74.02,40.70],[-73.97,40.70],[-73.99,40.75],[-74.02,40.70]]]}' \
  -G | jq '.total, (.results[0].property.geo)'
# Expect: total > 0; sampled point lies within the triangle
```

**Facets.** The payload carries counts:

```bash
curl -s 'http://localhost:8787/search?bbox=-74.02,40.70,-73.95,40.80' \
  | jq '.facets | {propertyType, listingType}'
# Expect: objects like {"condo": 42, "coop": 11} and {"sale": 30, "rental": 23}
```

**Clusters.** Zoomed-out aggregation returns cells, not raw listings:

```bash
curl -s 'http://localhost:8787/search/clusters?bbox=-74.05,40.65,-73.90,40.85&zoom=11' \
  | jq '.[0] | {geohash, lat, lng, count}'
# Expect: 200 (not 501), a small array of clusters whose counts sum to the total in view
```

**Index sanity (psql).** Confirm the GiST index is chosen:

```sql
EXPLAIN ANALYZE
SELECT count(*) FROM properties p
WHERE ST_MakeEnvelope(-74.02,40.70,-73.95,40.80,4326) && p.geom;
-- Expect an Index Scan / Bitmap Index Scan using properties_geom_gix (not a Seq Scan)
```

---

## Stretch goals

- **Facet correctness:** compute each facet over the filtered set *excluding that facet's own predicate* (so selecting "Condo" doesn't zero out the other property-type counts) — the classic faceted-search subtlety.
- **Zoom-aware endpoint switch:** below a zoom threshold return clusters, above it return pins, from a single `/search` call.
- **Distance sort:** when `near` is present, add `ORDER BY p.geom::geography <-> $point` (KNN via the GiST `<->` operator) as a `sort=distance` option.
- **Polygon hardening:** reject self-intersecting rings with `ST_IsValid` / repair with `ST_MakeValid`; cap vertex count to bound cost.
- **CDC path:** publish a `listing.changed` event and sketch the OpenSearch indexer consumer in `apps/api/src/events/handlers.ts` — the eventually-consistent read model made real.

---

## Interview talking points

- **Three query shapes, one problem:** `geo_bounding_box` (viewport) vs `geo_distance` (radius) vs polygon/`geo_shape` (drawn boundary) — I can name the PostGIS operator for each (`&&` + `ST_MakeEnvelope`, `ST_DWithin`, `ST_Contains`) and their ES equivalents.
- **SRID 4326 + geography casts:** geometry math in 4326 is in *degrees* (fine for bbox overlap, wrong for "2 km"); casting to `geography` gives true metric distance on the spheroid. Picking the right one per query is the tell of someone who's actually shipped geo.
- **GiST = candidate-then-refine:** the R-tree gives a cheap bounding-box candidate set (`&&`), then an exact predicate (`ST_Contains`/`ST_DWithin`) refines it. For points the coarse pass is usually exact; for polygons the refine step matters.
- **When Postgres is enough:** at Finnever's cardinality a single GiST index answers all three in <100ms — Elasticsearch would be premature complexity. I add it when I need relevance ranking, fuzzy text, and horizontal read scale, not before.
- **Search as an eventually-consistent read model:** if I do add OpenSearch, Postgres stays the system of record and the index is fed by CDC — I trade a little staleness for relevance and scale, and I can articulate that consistency boundary.
- **Everything parameterized:** coordinates are bind params, never string-interpolated — geo endpoints are a favorite SQL-injection surface.
