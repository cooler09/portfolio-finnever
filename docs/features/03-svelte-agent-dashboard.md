# Feature 03 — Agent analytics dashboard (SvelteKit + ClickHouse)

**Goal:** implement the `/analytics/*` endpoints against ClickHouse and wire the SvelteKit dashboard's metric cards + a views sparkline to real data.
**Difficulty:** Core
**Primary skill:** SvelteKit (`load()` + SSR) and reading an OLAP store.

---

## Why this matters

Every real proptech team runs an internal agent console next to the public
portal: "how many people looked at my listings, how many turned into leads, and
where in the funnel am I leaking?" At Finnever the public numbers (impressions,
views, saves) live in ClickHouse precisely because they are append-heavy and
read analytically — the exact workload Postgres is bad at. This feature is the
canonical **OLAP-backed dashboard**: fan-in events, aggregate by day/agent/stage,
serve typed JSON, render fast.

It's also the repo's honest **two-frontend** story. The public portal is
Next.js (React) because it's SEO-critical and shares its component model with the
Expo mobile app. The agent dashboard is SvelteKit because it's an internal,
perf-sensitive tool: no VDOM, a smaller bundle, and `load()`/SSR that make
data-first pages trivial. In an interview you should be able to defend *both*
choices and name the maintenance tension of running two stacks.

---

## Where in the code

**API (Hono) — three 501 stubs to implement:**
`apps/api/src/routes/analytics.ts`

```ts
analytics.get('/listings/:id/views', (c) => notImplemented(c, ...)); // sparkline
analytics.get('/agents/:id/summary', (c) => notImplemented(c, ...)); // cards
analytics.get('/leads/funnel',       (c) => notImplemented(c, ...)); // funnel
```

Clients you already have:
- `apps/api/src/db/clickhouse.ts` → `clickhouse` (an `@clickhouse/client`), and `pingClickHouse()`.
- `apps/api/src/db/postgres.ts` → `query(text, params)` for the agent→listing-id join.
- `apps/api/src/lib/http.ts` → `badRequest` / `notFound` for guard rails.

ClickHouse schema (`infra/clickhouse/01_schema.sql`, database `finnever_analytics`):
- `listing_views(event_id, listing_id, session_id, surface, referrer, occurred_at)`
- `lead_events(event_id, lead_id, listing_id, agent_id Nullable, event_type, channel, intent, score Nullable, occurred_at)`

Both are `MergeTree`. The seed (Feature 02) preloads sample rows, so you can build
the dashboard against real data **before** the live ingestion path exists.

**Dashboard (SvelteKit) — placeholders to replace:**
- `apps/dashboard/src/lib/api.ts` — has `fetchAgentSummary()` (returns `null` on 501) and the `AgentSummary` type. Add `fetchListingViews()` + a funnel fetcher.
- `apps/dashboard/src/routes/+page.ts` — the `load()`; already calls the summary + leads in parallel and degrades gracefully.
- `apps/dashboard/src/routes/+page.svelte` — metric cards render `—` placeholders with a "build Feature 02 + 03" note; `Leads` is the only live value (from the inbox payload). No sparkline yet.

---

## Build it

### 1. Views timeseries — `GET /analytics/listings/:id/views`

The sparkline query. Group raw views by calendar day. Parameterise the id —
never string-concatenate into ClickHouse SQL.

```ts
const rows = await clickhouse
  .query({
    query: `
      SELECT toDate(occurred_at) AS d, count() AS views
      FROM finnever_analytics.listing_views
      WHERE listing_id = {id:UUID}
      GROUP BY d ORDER BY d`,
    query_params: { id },
    format: 'JSONEachRow',
  })
  .then((r) => r.json<{ d: string; views: string }>());
// ClickHouse returns counts as strings — coerce to Number for the wire type.
return c.json({ listingId: id, series: rows.map((r) => ({ date: r.d, views: Number(r.views) })) });
```

Design note: `count()` on the raw table is fine at this volume. The schema file
leaves you a **TODO to add a daily `SummingMergeTree` materialized view** — do
that in the stretch goal and swap the `FROM` clause; the endpoint contract
doesn't change. That's the whole point of pre-aggregation: same JSON, cheaper read.

### 2. Agent summary — `GET /analytics/agents/:id/summary`

The cards: total views, total leads, conversion. You need the agent's listings.
`listing_views` has no `agent_id`, so resolve listing ids from Postgres, then
aggregate in ClickHouse. (`lead_events` *does* carry `agent_id`, so leads can be
filtered directly — but views must go through the listing join.)

```ts
const { rows: listings } = await query<{ id: string }>(
  'SELECT id FROM listings WHERE list_agent_id = $1',
  [agentId],
);
const listingIds = listings.map((l) => l.id);
if (listingIds.length === 0) return c.json({ totalViews: 0, leads: 0, conversion: 0, avgDaysOnMarket: 0 });

const [{ views }] = await clickhouse
  .query({
    query: `SELECT count() AS views FROM finnever_analytics.listing_views
            WHERE listing_id IN {ids:Array(UUID)}`,
    query_params: { ids: listingIds },
    format: 'JSONEachRow',
  })
  .then((r) => r.json<{ views: string }>());

const [{ leads }] = await clickhouse
  .query({
    query: `SELECT countIf(event_type = 'captured') AS leads
            FROM finnever_analytics.lead_events WHERE agent_id = {id:UUID}`,
    query_params: { id: agentId },
    format: 'JSONEachRow',
  })
  .then((r) => r.json<{ leads: string }>());
```

Conversion is `leads / views` (guard divide-by-zero → `0`). Return the shape the
dashboard already types (`AgentSummary` in `src/lib/api.ts`):
`{ totalViews, leads, conversion, avgDaysOnMarket }`. Compute `avgDaysOnMarket`
from Postgres (`AVG(days_on_market)`) since that's OLTP truth, not clickstream.

### 3. Lead funnel — `GET /analytics/leads/funnel`

`countIf` per stage in one pass. Optionally scope by `?agentId=` and a time
window.

```ts
const [row] = await clickhouse
  .query({
    query: `
      SELECT
        countIf(event_type = 'captured')       AS captured,
        countIf(event_type = 'scored')         AS scored,
        countIf(event_type = 'status_changed') AS statusChanged
      FROM finnever_analytics.lead_events
      WHERE occurred_at >= now() - INTERVAL 30 DAY`,
    format: 'JSONEachRow',
  })
  .then((r) => r.json<Record<string, string>>());
return c.json({ stages: [
  { stage: 'captured', count: Number(row.captured) },
  { stage: 'scored', count: Number(row.scored) },
  { stage: 'status_changed', count: Number(row.statusChanged) },
] });
```

Keep every analytics read on the ClickHouse client — **never** touch `pool`
except for the small id/DOM lookups. The whole architecture exists to keep these
scans off the OLTP path serving the public portal.

### 4. Wire the dashboard

Add fetchers to `apps/dashboard/src/lib/api.ts` mirroring `fetchAgentSummary`
(handle 501 → `null` so the page keeps degrading gracefully pre-implementation):

```ts
export interface ViewPoint { date: string; views: number; }
export async function fetchListingViews(fetchFn: Fetch, listingId: string): Promise<ViewPoint[]> {
  const res = await fetchFn(`${API_URL}/analytics/listings/${encodeURIComponent(listingId)}/views`);
  if (res.status === 501) return [];
  if (!res.ok) throw new Error(`GET /analytics/listings/:id/views failed: ${res.status}`);
  return ((await res.json()) as { series: ViewPoint[] }).series;
}
```

In `+page.ts`, fetch the series alongside the existing calls (pick a listing id
from the leads payload, or the agent's top listing) and add it to the returned
`data`. In `+page.svelte`, the cards already read `data.summary` — once the
endpoint returns JSON instead of 501, `data.summary` is non-null and the
placeholders fill in automatically. Then add a tiny **inline-SVG sparkline** — no
chart library:

```svelte
<script lang="ts">
  let { points }: { points: number[] } = $props();
  const W = 120, H = 32, max = $derived(Math.max(1, ...points));
  const d = $derived(points.map((v, i) =>
    `${i === 0 ? 'M' : 'L'} ${(i / Math.max(1, points.length - 1)) * W} ${H - (v / max) * H}`
  ).join(' '));
</script>
<svg viewBox="0 0 {W} {H}" width={W} height={H} role="img" aria-label="Views trend">
  <path {d} fill="none" stroke="#b4553b" stroke-width="1.5" />
</svg>
```

(A CSS flexbox of `<div>` bars is an equally valid, dependency-free alternative.)

---

## Acceptance criteria

Run with Feature 02's seed loaded (`pnpm --filter @finnever/api seed` after
`pnpm db:up`) and the API on `:8787`.

1. **Views timeseries returns JSON, not 501.** Grab a real listing id from
   `GET /listings`, then:
   ```bash
   curl -s localhost:8787/analytics/listings/<LISTING_ID>/views | jq
   # → { "listingId": "...", "series": [ { "date": "2026-06-30", "views": 4 }, ... ] }
   ```
   The array is non-empty and `views` are numbers.

2. **Agent summary returns the card shape with non-zero values.** Grab an agent
   id (`SELECT id FROM agents LIMIT 1`):
   ```bash
   curl -s localhost:8787/analytics/agents/<AGENT_ID>/summary | jq
   # → { "totalViews": >0, "leads": >=0, "conversion": 0..1, "avgDaysOnMarket": >0 }
   ```

3. **Funnel returns ordered stages.**
   ```bash
   curl -s localhost:8787/analytics/leads/funnel | jq '.stages'
   # → [ {"stage":"captured","count":N}, {"stage":"scored",...}, {"stage":"status_changed",...} ]
   ```

4. **Sanity-check the raw store directly** (values should match the endpoint):
   ```sql
   SELECT toDate(occurred_at) d, count() FROM finnever_analytics.listing_views
   WHERE listing_id = '<LISTING_ID>' GROUP BY d ORDER BY d;
   ```

5. **Dashboard renders real data.** With the API up, `apps/dashboard` (`:5173`)
   shows a **non-zero Total views** card, a **Conversion %**, and a **sparkline** —
   the "Implement Feature 02 + 03" placeholder note is gone from those cards.

---

## Stretch goals

- **Pre-aggregate.** Add the daily `SummingMergeTree` materialized view the
  schema TODO asks for, backfill it, and repoint the timeseries query. Diff the
  scanned-rows in `EXPLAIN` / `system.query_log` to show the win.
- **Time-range + surface filters.** Accept `?from=&to=&surface=web` on the
  timeseries endpoint and add controls in the SvelteKit page (drives `load()` via
  `url.searchParams`, so SSR re-runs on navigation).
- **Per-listing table on the dashboard** with a sparkline per row (small multiples).
- **Cache headers.** Set `Cache-Control: s-maxage` on the analytics responses —
  these are tolerant of seconds-stale data and shouldn't hit ClickHouse per request.
- **Streaming/skeletons.** Return a `load()` promise for the slow summary and use
  SvelteKit's `{#await}` so the shell paints instantly.

---

## Interview talking points

- **OLAP vs OLTP separation of duties.** Views/leads land in ClickHouse via the
  event stream; Postgres stays the source of truth. Analytics reads never touch
  the OLTP path serving the public portal — a deliberate isolation, not an accident.
- **Pre-aggregation vs on-the-fly.** `count() … GROUP BY toDate()` is fine at low
  volume; a `SummingMergeTree` rollup keeps the same JSON contract while turning a
  scan into a lookup. Know when each is worth it.
- **SvelteKit `load()` + SSR.** Data is fetched server-side with the framework
  `fetch`, typed end-to-end, and the page degrades to a "start the API" state
  instead of throwing — no client waterfalls.
- **Next.js vs SvelteKit, chosen on purpose.** React/Next for the SEO-critical
  portal that shares a model with Expo; Svelte for the internal, perf-sensitive
  console (no VDOM, smaller bundle). The honest cost is two stacks to maintain.
- **Cross-store joins.** `listing_views` has no `agent_id`, so the agent summary
  resolves listing ids from Postgres and aggregates in ClickHouse — a real
  federated-read pattern, and a place to discuss denormalising `agent_id` into the
  events to avoid the round-trip.
- **Typed contracts.** The endpoints return exactly the `AgentSummary`/series
  shapes the dashboard already codes against, so implementing the backend flips
  placeholders to live values with zero UI churn.
