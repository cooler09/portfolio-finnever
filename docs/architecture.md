# Finnever — System Architecture

Finnever is an AI-native NYC real-estate marketplace: a media-and-technology
company that sells real estate. This document is the system map — the durable
mental model behind the repo. Read it before the feature guides in
`docs/features/`; each of those is a slice of what is drawn here.

The stack is deliberately polyglot to mirror the real proptech stack it
rehearses (Serhant / S.MPLE-style): a TypeScript product surface, a Python
data/ML surface, an OLTP source of truth, an OLAP read model, and an event bus
gluing them so writes stay fast and reads stay rich.

---

## 1. The big picture

```
        CLIENTS (edge, read-mostly)                    PRODUCT SURFACE (TS)
 ┌───────────────────────────────────┐        ┌──────────────────────────────┐
 │ apps/web        Next.js 15  :3000  │        │ apps/api   Hono/@hono/node    │
 │   public luxury portal (buyers)    │  HTTP  │   src/index.ts   :8787        │
 │ apps/dashboard  SvelteKit   :5173  │◄──────►│   routes/*  lib/*  db/*       │
 │   agent analytics (sellers)        │  JSON  │   events/{bus,handlers}.ts    │
 │ apps/mobile     Expo/RN            │        └───────┬───────────────┬──────┘
 │   agent lead inbox + push          │                │ write   read  │ emit
 └───────────────────────────────────┘                ▼               ▼
                                             ┌──────────────┐   ┌──────────────┐
   packages/types  @finnever/types           │  Postgres    │   │  Event bus   │
   zod schemas + inferred TS — the ONE       │  + PostGIS   │   │ events/bus.ts│
   contract shared by every TS surface       │  OLTP / SoR  │   │ memory|kafka │
   (domain, events, search)                  └──────┬───────┘   └──────┬───────┘
                                                     │ CDC-by-event     │ fan-out
                                                     ▼                  ▼
                                             ┌──────────────┐   ┌──────────────┐
   services/ml  finnever-ml (FastAPI :8000)  │  ClickHouse  │   │ consumers:   │
   Python — lead scoring, AVM, ETL           │  OLAP / read │   │ CH ingest,   │
   called over HTTP by @finnever/api ───────►│  model       │◄──┤ AI triage,   │
                                             └──────────────┘   │ saved-search │
                                                                │ notify       │
                                                                └──────────────┘
```

Ports and identities (all default to `http://localhost:8787` for the API via
`NEXT_PUBLIC_API_URL` / `PUBLIC_API_URL` / `EXPO_PUBLIC_API_URL`):

| Surface | Package | Tech | Port | Audience |
| --- | --- | --- | --- | --- |
| `apps/web` | `@finnever/web` | Next.js 15 | 3000 | Buyers / renters (public) |
| `apps/dashboard` | (SvelteKit) | SvelteKit + Vite | 5173 | Agents (analytics) |
| `apps/mobile` | (Expo) | Expo Router / RN | — | Agents (lead inbox) |
| `apps/api` | `@finnever/api` | Hono on Node 22 | 8787 | All clients |
| `services/ml` | `finnever-ml` | FastAPI / uvicorn | 8000 | API only (private) |
| `packages/types` | `@finnever/types` | zod + tsc | — | Every TS surface |

`services/ml` is deployed **outside** the pnpm workspace on purpose: TypeScript
owns the product surface, Python owns the data/ML surface, and they talk over
HTTP — never a shared import.

---

## 2. The central modeling decision: Property vs Listing

The single most important schema choice in `packages/types/src/domain.ts` and
`infra/postgres/01_schema.sql` is separating the **durable physical asset** from
the **offering that has a lifecycle**.

```
Building  ──1:N──►  Property (a Unit)  ──1:N──►  Listing  ──1:1──►  ListingDetail
(the structure,     (Apt 4B — the thing         (this offering:      (media, price
 shared amenities,   that physically exists       for sale/rent,       history,
 year built, geom)   forever)                     a price, a status)   agent, office)
```

- A **Building** is the structure: address, `year_built`, amenities, and one
  `geom geometry(Point,4326)` indexed by GiST (`properties_geom_gix`) for
  PostGIS search.
- A **Property** (Unit) is the apartment/townhouse — the asset that endures.
- A **Listing** is *one offering* of that property: a `ListingType`
  (`sale`/`rental`), a `ListingStatus`, a `list_price BIGINT` (**cents**), an
  agent, and provenance.

**Why the split matters.** The same physical apartment is listed many times over
its life — sold in 2019, rented in 2021, sold again in 2026, each with different
agents, prices, and photos. If "listing" and "property" were one row you would
either lose history on every relist or duplicate the durable facts on every
offering. Splitting them gives you:

1. A stable identity to hang **price history** and **provenance** on
   (`PriceHistoryEvent`, `price_history` table).
2. Honest comps/analytics — "this unit's sale history" is a query, not a guess.
3. A clean dedup target: an MLS feed re-advertises *offerings*; entity
   resolution collapses them onto the canonical property (Feature 10).

This is the classic proptech data-modeling interview question, and the repo
takes the durable-asset-plus-lifecycle-offering side deliberately.

---

## 3. Read/write split: Postgres writes, ClickHouse reads, events bridge

```
   WRITE PATH (must be correct + fast)          READ PATH (must be rich + fast)
   ────────────────────────────────────         ───────────────────────────────
   POST /leads, POST /events/view        ┌────►  GET /analytics/* , dashboard
        │                                │       GET /search (geo)
        ▼                                │            ▲
   Postgres (OLTP, source of record) ────┘            │
        │ makeEvent(...) + bus.publish              ClickHouse
        ▼                                          (OLAP read model,
   Event bus  ──fan-out──►  consumers ──ingest──►   denormalized, MergeTree)
```

- **Postgres + PostGIS is the system of record.** Every fact that must be
  correct and transactional lives here: `offices`, `agents`, `buildings`,
  `properties`, `listings`, `media`, `price_history`, `users`,
  `saved_searches` (`criteria JSONB`), `leads` (`score`, `score_reason`).
  Prices are integer **cents**; timestamps are ISO strings.
- **ClickHouse is a denormalized analytical read model**, database
  `finnever_analytics`: `listing_views(event_id, listing_id, session_id,
  surface, referrer, occurred_at)` and `lead_events(event_id, lead_id,
  listing_id, agent_id, event_type, channel, intent, score, occurred_at)`,
  both `MergeTree`. It answers "views per listing per day", "lead funnel",
  "agent summary" — high-cardinality aggregations Postgres should not carry.
- **Events are the bridge.** Rather than dual-writing (which risks divergence)
  or CDC tooling (overkill for the exercise), the API publishes a domain event
  after the OLTP write and a consumer ingests it into ClickHouse. The write
  path never waits on analytics.

The contract for what may cross the bus is `FinneverEvent` in
`packages/types/src/events.ts` — a zod discriminated union on `type`, each event
an envelope `{ id, type, key, occurredAt, version, data }`:

```
listing.created   listing.price_changed  listing.status_changed
lead.captured     lead.scored
listing.viewed    listing.saved
```

`makeEvent(type, key, data)` (in `apps/api/src/events/bus.ts`) builds and
**validates** the envelope, so a malformed event can never reach a consumer.
The default driver is an in-process `EventEmitter` (`MemoryEventBus`); the
Kafka/Redpanda driver is a deliberate stub (Feature 07). Consumers isolate
failures — a throwing handler logs and never takes down the publisher:

```ts
// apps/api/src/events/bus.ts
subscribe(type, (event) => {
  Promise.resolve(handler(event)).catch((err) =>
    console.error(`[bus] handler for "${type}" failed:`, err),
  );
});
```

Consumers are registered in one place, `apps/api/src/events/handlers.ts` — the
fan-out map. Today most are no-op TODOs pointing at their feature guide.

---

## 4. Two end-to-end data flows

### Flow A — a consumer views a listing (analytics)

```
apps/web (listing page)
  └─ POST /events/view {listingId, sessionId, surface, referrer?}
       └─ routes/track.ts → makeEvent('listing.viewed', listingId, {...})
            └─ bus.publish(...)                        ── returns 202 immediately
                 └─ consumer 'listing.viewed'  (handlers.ts, Feature 02)
                      └─ batch + idempotent INSERT → ClickHouse listing_views
                           └─ GET /analytics/listings/:id/views (routes/analytics.ts)
                                └─ apps/dashboard reads it (SvelteKit, Feature 03)
```

The portal fires and forgets; the agent dashboard sees the view seconds later
via the OLAP read model. The API request that recorded the view did zero
analytics work.

### Flow B — a lead arrives, is AI-triaged, and pushes to mobile

```
apps/web (contact form)
  └─ POST /leads {listingId, name, email, phone?, message?, intent, channel}
       └─ routes/leads.ts → INSERT lead (Postgres)  ── returns {id, status} now
            └─ makeEvent('lead.captured', leadId, {...}) → bus.publish
                 ├─ consumer 'lead.captured' → ClickHouse lead_events (Feature 02)
                 └─ consumer 'lead.captured' → AI triage (Feature 05):
                      ├─ POST services/ml:8000 /score  (rules/features) AND/OR
                      ├─ Claude Haiku via lib/anthropic.ts (MODELS.fast)
                      ├─ UPDATE leads SET score, score_reason (Postgres)
                      └─ makeEvent('lead.scored', leadId, {...}) → bus.publish
                           ├─ ClickHouse lead_events (score column)
                           └─ push notification → apps/mobile inbox (Feature 09)
```

Note the model tiering: cheap/fast `MODELS.fast` (claude-haiku-4-5) for
high-volume triage, `MODELS.assistant` (claude-opus-4-8) reserved for the
agentic "chief of staff" assistant (Feature 06). The capture request returns
before any AI runs — scoring is asynchronous fan-out.

---

## 5. Cross-cutting concerns

These constraints cut across every feature; treat them as first-class, not
afterthoughts. They are also the difference between a demo and something a real
brokerage could ship.

### Provenance + dedup (Feature 10)

Listings arrive from feeds, not just internal entry. `listings` carries
`source_mls` / `source_key` with a `UNIQUE(source_mls, source_key)` constraint,
and the domain has a `Provenance` type. Ingestion (`apps/api/src/routes/ingest.ts`,
`POST /ingest/mls`) must **normalize → entity-resolve → idempotently upsert**:
block candidates on geohash + normalized address, fuzzy-match, then collapse
duplicate *offerings* onto the canonical property. Re-running the same feed must
not create duplicates — that is what the unique key and upsert guarantee.

### Status freshness

A stale "for sale" listing is worse than none. `ListingStatus` transitions emit
`listing.status_changed`; `price_history` records `listing.price_changed`. The
read model and any ranking must respect status, and ingestion must expire
offerings absent from a fresh feed.

### Fair-housing constraints (FHA + HUD 2024 AI guidance)

The federal Fair Housing Act plus HUD's 2024 guidance on AI/tenant screening and
targeted advertising constrain **search, ranking, and AI-generated copy**:

- Ranking/search (Feature 01) must not proxy protected classes — no ranking on
  neighborhood demographics, "good schools" as a demographic dog-whistle, etc.
- AI listing descriptions (Feature 04) and the assistant (Feature 06) must not
  produce steering language ("great for families", "safe neighborhood",
  religious/ethnic framing). Bake refusals/guardrails into the prompt in
  `apps/api/src/lib/anthropic.ts` callers and validate output.
- Lead triage (Feature 05) must score on **behavioral/financial** signals only,
  never protected characteristics — and keep `score_reason` auditable.

### NYC condo/co-op/rental nuances

New York is not a generic US market, and `PropertyType` reflects it:

- **Co-ops** are *shares in a corporation with a proprietary lease*, not real
  property — no deed, board approval required, financing and comps behave
  differently. Model them as a distinct `PropertyType`, not a condo.
- The market is **rental-heavy**; `ListingType.rental` is a first-class path,
  not an afterthought, all the way to mobile leads.
- There is **no classic MLS**: NYC runs on **REBNY's RLS** (and syndication
  feeds). Feature 10's "MLS ingestion" is really RLS/RESO-shaped feed
  ingestion — hence the generic `source_mls` provenance column.

---

## 6. Feature → files map

The ten practice features (see `TODO.md` and `docs/features/NN-*.md`) each touch
a specific slice of this architecture:

| # | Feature | Layer | Primary files |
| --- | --- | --- | --- |
| 01 | PostGIS geo search | OLTP read | `apps/api/src/routes/search.ts`, `apps/api/src/lib/listing-repo.ts`, `infra/postgres/01_schema.sql` |
| 02 | ClickHouse ingestion | Event→OLAP | `apps/api/src/events/handlers.ts`, `apps/api/src/db/clickhouse.ts`, `infra/clickhouse/01_schema.sql` |
| 03 | SvelteKit agent dashboard | OLAP read UI | `apps/api/src/routes/analytics.ts`, `apps/dashboard/src/**` |
| 04 | AI listing description | LLM + compliance | `apps/api/src/routes/ai.ts`, `apps/api/src/lib/anthropic.ts` |
| 05 | AI lead triage + scoring | Event + AI + ML | `apps/api/src/events/handlers.ts`, `apps/api/src/lib/anthropic.ts`, `services/ml/app/scoring.py` |
| 06 | AI "chief of staff" assistant | Agentic tool loop | `apps/api/src/routes/ai.ts`, `apps/api/src/lib/anthropic.ts` |
| 07 | Event-driven fan-out (Kafka) | Messaging | `apps/api/src/events/bus.ts`, `apps/api/src/events/handlers.ts`, `docker-compose.yml` (`events` profile) |
| 08 | Saved searches + notifications | Standing query | `apps/api/src/routes/saved-searches.ts`, `apps/api/src/events/handlers.ts` |
| 09 | Mobile lead inbox + push | Mobile | `apps/mobile/**`, `apps/api` (new `GET`/`PATCH /leads/:id`) |
| 10 | MLS ingestion + dedup | Ingest pipeline | `apps/api/src/routes/ingest.ts`, `infra/sample-feed.json` |

Everything not yet built returns a `501` from its route with a pointer to its
guide (see the STUB endpoints in `apps/api/src/index.ts`), while the runnable
spine — `GET /listings`, `GET /listings/:id`, `POST /leads`, `GET /leads`,
`POST /events/view`, `GET /health` — already works end to end.

---

## 7. Boot & wiring reference

- **Config**: a single root `.env` (from `.env.example`). Node surfaces read
  `NEXT_PUBLIC_API_URL` / `PUBLIC_API_URL` / `EXPO_PUBLIC_API_URL`; the API
  reads `DATABASE_URL`, `CLICKHOUSE_URL/USER/PASSWORD/DB`, `ANTHROPIC_API_KEY`,
  `EVENT_BUS_DRIVER`, `ML_PORT`, `KAFKA_BROKERS`. Python (`services/ml`) loads
  the *same* root `.env` (three levels up) so there is one source of config.
- **Contracts**: `@finnever/types` is imported by every TS surface — the API
  validates inbound bodies and outbound events against the same zod schemas the
  clients infer their types from. Change a schema once, and web/dashboard/mobile
  all see it.
- **API startup** (`apps/api/src/index.ts`): mount routes → `registerConsumers()`
  → `bus.start()` → `serve(...)`. `/health` probes Postgres, ClickHouse, the bus
  driver, and whether Anthropic is configured — the fastest way to see which
  layers are live.
- **Local infra**: `docker-compose.yml` provides Postgres/PostGIS and ClickHouse
  (and a Kafka/Redpanda `events` profile for Feature 07). Schemas live in
  `infra/postgres/01_schema.sql` and `infra/clickhouse/01_schema.sql`.

---

## 8. Design principles (why it is shaped this way)

1. **One source of truth, many read models.** Postgres owns correctness;
   ClickHouse and the AI surfaces are derived and rebuildable from events.
2. **Async by default.** Anything a client does not need in its response
   (analytics, AI scoring, notifications, saved-search matching) is fan-out,
   not inline — the write path stays fast and resilient.
3. **Right tool per surface.** TS for product, Python for data/ML, Postgres for
   OLTP, ClickHouse for OLAP, an event bus to decouple them — the real proptech
   stack, in miniature.
4. **Model the domain, not the screen.** Property-vs-Listing, cents-not-floats,
   explicit provenance, and NYC co-op/rental realities are baked into the types
   so features inherit them for free.
5. **Compliance is architecture.** Fair-housing and provenance are constraints
   on the schema, the ranking, and the prompts — not a checkbox at the end.
