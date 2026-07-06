# Finnever

**An AI-native real-estate marketplace — a full-stack practice project.**

Finnever is a fictional NYC brokerage ("a media-and-technology company that sells
real estate") built as a **portfolio / learning project** that mirrors a modern
proptech stack end-to-end. The point isn't the brand — it's to give you a real,
running system across every layer, with **10 substantial features left as guided
TODOs** so you can build the hard parts yourself.

The runnable spine works today: browse listings, open a detail page, submit a
lead, and watch the event bus fan out. The 10 features (geo search, ClickHouse
analytics, an AI "chief of staff," MLS ingestion + dedup, and more) are yours to
implement — each with a guide in [`docs/features/`](docs/features/).

---

## The stack

| Layer | Tech | Package |
| --- | --- | --- |
| Public portal (SEO) | **Next.js 15** (App Router, RSC) | `apps/web` — :3000 |
| Agent dashboard (internal) | **SvelteKit** | `apps/dashboard` — :5173 |
| Agent mobile app | **Expo / React Native** | `apps/mobile` |
| API | **Hono** (Web-standard, edge-friendly) | `apps/api` — :8787 |
| ML / data / AVM | **Python + FastAPI** | `services/ml` — :8000 |
| System of record (OLTP) | **Postgres + PostGIS** | `infra/postgres` — :5432 |
| Analytics (OLAP) | **ClickHouse** | `infra/clickhouse` — :8123 |
| Event bus | in-process → **Kafka/Redpanda** (≈ Azure Event Hubs) | `apps/api/src/events` |
| Shared contract | **zod** schemas + inferred types | `packages/types` (`@finnever/types`) |
| AI features | **Claude** (`@anthropic-ai/sdk`) | Opus 4.8 + Haiku 4.5 |

Cross-cutting themes baked in: **event-driven architecture**, **spec-driven
development** (one shared `@finnever/types` contract), and a codebase kept
deliberately typed + spec-anchored so **AI-assisted coding** is a force
multiplier. See [`docs/architecture.md`](docs/architecture.md) and
[`docs/stack-rationale.md`](docs/stack-rationale.md).

---

## Prerequisites

- **Node 22** and **pnpm 9** (`corepack enable` or `npm i -g pnpm`)
- **Docker** (for Postgres + ClickHouse)
- **Python 3.11+** (only for the `services/ml` service)
- Optional: an **`ANTHROPIC_API_KEY`** to run the AI features (04, 05, 06)

## Quick start

```bash
cp .env.example .env          # one env file for the whole monorepo
pnpm install

pnpm db:up                    # start Postgres + ClickHouse (schema auto-applies)
pnpm seed                     # load 12 NYC listings + a month of sample analytics

pnpm dev                      # runs the API + Next portal + SvelteKit dashboard
```

Then open:

- **http://localhost:3000** — the public portal (browse, filter, open a listing, contact an agent)
- **http://localhost:5173** — the agent dashboard
- **http://localhost:8787/health** — the API health check

> `pnpm dev` starts `@finnever/api`, `@finnever/web`, and `@finnever/dashboard`
> (every package with a `dev` script). Run the other surfaces separately:

```bash
pnpm --filter @finnever/mobile start        # Expo (scan the QR with Expo Go)

cd services/ml && python3 -m venv .venv && source .venv/bin/activate \
  && pip install -r requirements.txt && uvicorn app.main:app --reload --port 8000
```

Useful scripts:

```bash
pnpm dev:core     # just API + web portal
pnpm typecheck    # typecheck every TS package
pnpm build        # production build
pnpm db:reset     # wipe DB volumes and re-init (then re-run pnpm seed)
pnpm migrate      # re-apply schemas to a running DB (idempotent)
```

---

## What works out of the box (the spine)

- `GET /listings`, `GET /listings/:id` — Postgres-backed search + detail
- `POST /leads` — captures a lead and **publishes `lead.captured`** onto the bus
- `POST /events/view` — **publishes `listing.viewed`** (feeds analytics)
- The Next.js portal renders SSR listing/detail pages, a contact form, and a view tracker
- The event bus (in-memory) fans events out to consumers — watch the API log

Everything else returns a friendly **`501` with a pointer to its feature guide**
until you build it.

## What you build — the 10 features

See **[`TODO.md`](TODO.md)** for the full index. Each links to a guide in
[`docs/features/`](docs/features/) with design notes, code pointers, acceptance
criteria, and interview talking points.

1. PostGIS geospatial search
2. ClickHouse ingestion pipeline
3. SvelteKit agent analytics dashboard
4. AI listing-description generator (fair-housing guardrails)
5. AI lead triage + scoring
6. AI "chief of staff" assistant (tool use)
7. Event-driven fan-out with Kafka/Redpanda
8. Saved searches + notifications
9. Mobile lead inbox + push
10. MLS-style ingestion + dedup

---

## Monorepo layout

```
finnever/
├─ apps/
│  ├─ api/          Hono API — listings/leads slice + feature stubs + event bus
│  ├─ web/          Next.js public portal
│  ├─ dashboard/    SvelteKit agent dashboard
│  └─ mobile/       Expo / React Native agent app
├─ packages/
│  └─ types/        @finnever/types — shared zod schemas + inferred types (the spec)
├─ services/
│  └─ ml/           Python FastAPI — lead scoring + AVM
├─ infra/
│  ├─ postgres/     PostGIS schema
│  ├─ clickhouse/   analytics schema
│  └─ sample-feed.json   mock RESO feed for Feature 10
├─ docs/
│  ├─ architecture.md
│  ├─ stack-rationale.md
│  └─ features/     the 10 feature guides
└─ docker-compose.yml
```

---

*Finnever is a fictional company created for practice. Any resemblance to a real
brokerage's stack is the whole point.*
