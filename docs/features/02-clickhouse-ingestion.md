# Feature 02 — ClickHouse ingestion pipeline

**Goal:** Make the analytics events that already flow across the bus actually land in ClickHouse — idempotently, in batches — and add a pre-aggregated daily rollup the dashboard can read.
**Difficulty:** Core
**Primary skill:** OLAP / event ingestion

## Why this matters

Every proptech company runs two databases with two different jobs. Postgres is the
**system of record** (OLTP): a listing's price, a lead's status — small, transactional,
consistent writes and point reads. But "how many times was this listing viewed this
week, by surface?" is an **analytical** question over millions of append-only rows, and
answering it on Postgres means table-bloating clickstream tables and cache-thrashing
scans. That workload belongs in a column store — ClickHouse at Serhant-style shops,
BigQuery/Snowflake elsewhere.

The interesting engineering is not "insert a row." It is the **bridge** between the two
stores. The naive answer — dual-write to Postgres and ClickHouse in the request handler —
couples your write path to a second system's availability and gives you no replay. The
grown-up answer is what this repo is scaffolded for: emit a domain **event**, and let an
async consumer project it into the analytics store. That is the same pattern (event
sourcing / CQRS read model) you would defend in a systems-design interview, and it is why
`apps/api/src/events/` exists at all.

You will hit the three classics of any ingestion pipeline: **batching** for throughput,
**idempotency** under at-least-once delivery, and **ordering**. Getting them right on a
toy is exactly how you talk about getting them right at scale.

## Where in the code

- **`apps/api/src/events/handlers.ts`** — three TODO subscribers wired but empty today:
  `listing.viewed`, `lead.captured`, `lead.scored`. They currently do nothing (the `*`
  subscriber logs every event; these do not persist). This is where your ingest consumer
  registers.
- **`apps/api/src/db/clickhouse.ts`** — exports a ready `clickhouse` client
  (`@clickhouse/client`, HTTP interface on `:8123`) and `pingClickHouse()`. Do not
  re-create it; import `clickhouse` from here.
- **`infra/clickhouse/01_schema.sql`** — tables `finnever_analytics.listing_views` and
  `finnever_analytics.lead_events` already exist (MergeTree, `PARTITION BY
  toYYYYMM(occurred_at)`, `ORDER BY (listing_id, occurred_at)`). The bottom of the file
  has a TODO comment where the rollup materialized view goes.
- **`apps/api/src/routes/track.ts`** — `POST /events/view` already publishes
  `listing.viewed`. **`apps/api/src/routes/leads.ts`** already publishes `lead.captured`.
  You do not touch these; you consume what they emit.
- Event envelope shape (see `packages/types/src/events.ts`): every event is
  `{ id, type, key, occurredAt, version, data }`. `id` is a UUID (your idempotency key);
  `occurredAt` is an ISO string; `data` is the type-specific payload.

The seed script pre-loads sample rows into both ClickHouse tables, so the Feature 03
dashboard renders before you build this — you are making it *live*, not bootstrapping it.

## Build it

### 1. A small batching writer, not one insert per event

Inserting a single row per HTTP view is an anti-pattern in ClickHouse: every `INSERT`
creates a new data part that the background merge process then has to compact. ClickHouse
*wants* fewer, larger inserts (thousands of rows). So buffer in memory and flush on
**either** a size threshold **or** a time interval — whichever trips first — so a quiet
listing's single view still lands within a second or two.

```ts
// apps/api/src/events/clickhouse-sink.ts (new small module, imported by handlers.ts)
type Sink<T> = { table: string; buffer: T[] };

const FLUSH_ROWS = 500;
const FLUSH_MS = 1000;

function makeSink<T>(table: string): Sink<T> {
  const sink: Sink<T> = { table, buffer: [] };
  // Time-based flush so low-traffic buffers don't sit forever.
  setInterval(() => void flush(sink), FLUSH_MS).unref();
  return sink;
}

async function flush<T>(sink: Sink<T>): Promise<void> {
  if (sink.buffer.length === 0) return;
  const values = sink.buffer.splice(0); // drain atomically (single-threaded JS)
  await clickhouse.insert({ table: sink.table, values, format: 'JSONEachRow' });
}

function enqueue<T>(sink: Sink<T>, row: T): void {
  sink.buffer.push(row);
  if (sink.buffer.length >= FLUSH_ROWS) void flush(sink);
}
```

Note the `.unref()` so the timer does not keep the process alive, and flushing on
`SIGTERM`/`bus.stop()` so an in-flight buffer is not lost on deploy.

### 2. Map the event envelope → table columns

The columns want a UUID `event_id` and a `DateTime64(3)` timestamp. Carry
`event.id` straight through — it is your dedup key — and format `occurredAt` to
`YYYY-MM-DD HH:MM:SS.mmm` (space-separated, millisecond precision) so ClickHouse parses
it into `DateTime64(3,'UTC')` without guessing.

```ts
// ISO 8601 -> 'YYYY-MM-DD HH:MM:SS.mmm'
const chTime = (iso: string) => iso.replace('T', ' ').replace('Z', '').slice(0, 23);

bus.subscribe('listing.viewed', (e) => {
  const d = e.data as EventOf<'listing.viewed'>['data'];
  enqueue(viewsSink, {
    event_id: e.id,
    listing_id: d.listingId,
    session_id: d.sessionId,
    surface: d.surface,
    referrer: d.referrer ?? '',
    occurred_at: chTime(e.occurredAt),
  });
});
```

Do the same for `lead.captured` → `lead_events` (`event_type: 'captured'`, carry
`channel`/`intent`, `score: null`, `agent_id: null`) and `lead.scored` → `lead_events`
(`event_type: 'scored'`, carry `score`, `agent_id` from `assignedAgentId`). **Design note:**
`lead.scored`'s payload (see `events.ts`) has `leadId`/`score`/`reason`/`assignedAgentId`
but **not** `listingId`/`channel`/`intent`. You either enrich from Postgres before
inserting, or accept those columns as empty for scored rows — call that tradeoff out loud;
it is exactly the kind of denormalization decision a reviewer wants to see you reason about.

### 3. Idempotency under at-least-once

The bus (and any real broker — Kafka in Feature 07) gives **at-least-once** delivery: on a
retry or a redeploy mid-flush the same event can arrive twice. Column stores do not enforce
unique constraints, so you cannot lean on the DB. Two honest options:

- **ReplacingMergeTree** keyed so duplicate `event_id`s collapse on merge — simplest, but
  dedup is *eventual* (only after a background merge), so reads must tolerate transient
  dupes or use `FINAL`.
- **Dedup at query time / count `DISTINCT event_id`** — keep the raw table append-only and
  make readers dedup. That is why `event_id` is in the schema at all.

Whichever you pick, the invariant is: **the same `event.id` inserted twice must not
double-count.** Say that sentence in the interview.

### 4. The rollup: SummingMergeTree + a `TO` materialized view

Scanning raw `listing_views` for every dashboard load does not scale. Add a
daily-per-listing counts table and a materialized view that maintains it incrementally on
insert — the MV is a trigger that fires as rows land in `listing_views`.

```sql
-- infra/clickhouse/01_schema.sql (replace the TODO block)
CREATE TABLE IF NOT EXISTS finnever_analytics.listing_views_daily
(
    listing_id UUID,
    day        Date,
    surface    LowCardinality(String),
    views      UInt64
)
ENGINE = SummingMergeTree
PARTITION BY toYYYYMM(day)
ORDER BY (listing_id, day, surface);

CREATE MATERIALIZED VIEW IF NOT EXISTS finnever_analytics.listing_views_daily_mv
TO finnever_analytics.listing_views_daily
AS
SELECT listing_id, toDate(occurred_at) AS day, surface, count() AS views
FROM finnever_analytics.listing_views
GROUP BY listing_id, day, surface;
```

`SummingMergeTree` collapses rows sharing the `ORDER BY` key by summing `views`, so the
table stays tiny (one row per listing/day/surface). Because MVs only see rows inserted
*after* they are created, backfill once from the pre-seeded raw rows:

```sql
INSERT INTO finnever_analytics.listing_views_daily
SELECT listing_id, toDate(occurred_at), surface, count()
FROM finnever_analytics.listing_views GROUP BY listing_id, toDate(occurred_at), surface;
```

Dashboard reads then become `SELECT sum(views) ... GROUP BY day` against the small table.
Use `sum()` (not `any()`) at read time since a merge may not have collapsed rows yet.

### 5. Why events, not dual writes (the architecture line)

Postgres stays the source of truth; ClickHouse is a **derived read model**. The producer
(`POST /events/view`, `POST /leads`) only publishes an event and never blocks on
ClickHouse. If ClickHouse is down, views still succeed and events replay later. The
production-grade alternative to "app emits events" is **CDC**: point **Debezium** at
Postgres's WAL and stream row changes into ClickHouse, so even out-of-band `UPDATE`s are
captured with zero app code. Events-from-the-app (this repo) and CDC-from-the-WAL are the
two standard bridges — know when you would reach for each.

## Acceptance criteria

Assume the stack is up (`docker compose up`) and the API is on `:8787`. Pick a real
listing id from `GET /listings`.

```bash
LID=$(curl -s localhost:8787/listings | jq -r '.results[0].id')

# Baseline count in ClickHouse (HTTP interface on :8123)
before=$(curl -s "http://localhost:8123/?query=SELECT%20count()%20FROM%20finnever_analytics.listing_views%20WHERE%20listing_id=%27$LID%27")

# Fire five views
for i in 1 2 3 4 5; do
  curl -s -X POST localhost:8787/events/view \
    -H 'content-type: application/json' \
    -d "{\"listingId\":\"$LID\",\"sessionId\":\"s-$i\",\"surface\":\"web\"}" -o /dev/null
done
sleep 2   # wait for a size- or timer-based flush

after=$(curl -s "http://localhost:8123/?query=SELECT%20count()%20FROM%20finnever_analytics.listing_views%20WHERE%20listing_id=%27$LID%27")
echo "before=$before after=$after"   # expect after == before + 5
```

- Raw table grows by exactly the number of views fired (no dupes, no drops).
- The rollup reflects the same delta:

```sql
SELECT sum(views) FROM finnever_analytics.listing_views_daily
WHERE listing_id = '<LID>' AND day = today();
-- equals the raw count() for today
```

- **Idempotency check:** re-insert one already-ingested `event_id` (or replay via the bus)
  and confirm the *effective* count does not increase (`count(DISTINCT event_id)`, or the
  ReplacingMergeTree collapses it after `OPTIMIZE ... FINAL`).
- `POST /leads` produces a `lead_events` row with `event_type='captured'`; Feature 05's
  `lead.scored` adds a matching `event_type='scored'` row.

## Stretch goals

- Flush on `bus.stop()` / `SIGTERM` and add a bounded-buffer backpressure guard (drop +
  metric, or block) so a ClickHouse outage cannot OOM the API.
- Add async-insert (`clickhouse.insert(..., { clickhouse_settings: { async_insert: 1 } })`)
  and compare it to your app-side batching — ClickHouse can buffer server-side too.
- Emit an ingest-lag metric (now − `occurred_at`) so you can see the pipeline falling
  behind.
- Materialize a second rollup for `lead_events` (daily funnel per surface/intent) to back
  Feature 03's funnel chart.
- Swap the dedup strategy from query-time `DISTINCT` to `ReplacingMergeTree(event_id)` and
  discuss the read-path change (`FINAL`).

## Interview talking points

- **Row vs columnar:** Postgres stores rows for cheap point writes/reads; ClickHouse stores
  columns so a "views per day" scan touches only the columns it needs and compresses hard —
  right tool per workload, not one DB doing both.
- **Append-heavy analytical scans:** clickstream is write-once, read-aggregated; a column
  store with partition pruning (`toYYYYMM`) turns "millions of rows" into "a few parts."
- **Idempotency + ordering under at-least-once:** carry `event.id` as a dedup key and design
  reads (or a ReplacingMergeTree) so a redelivered event never double-counts — the invariant
  survives retries and redeploys.
- **Batching for throughput:** buffer and flush on size-or-timer; many tiny inserts create
  too many parts and starve the merge engine. Trade a little latency for a lot of throughput.
- **ClickHouse is never the source of truth:** it is a derived read model rebuilt from the
  event log; if it is wrong or lost, replay/CDC re-projects it from Postgres.
- **Materialized views / SummingMergeTree:** pre-aggregate on write so the dashboard reads a
  tiny rollup instead of scanning raw rows — CQRS read models, done in the database.
