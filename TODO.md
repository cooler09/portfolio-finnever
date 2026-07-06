# Finnever — features to build

Ten guided TODOs. Each one is a real, self-contained slice of a proptech
marketplace, chosen to exercise a specific part of the stack. Build them in any
order — the runnable spine (listings, leads, event bus) is already in place, and
every unbuilt feature returns a `501` pointing at its guide.

**Weighting:** the AI/LLM (04, 05, 06), ClickHouse (02, 03), and SvelteKit (03)
features are the deepest, per the interview focus — but geo, events, mobile, and
ingestion are all covered so the whole stack is represented.

| # | Feature | Difficulty | Primary skill | Guide |
| --- | --- | --- | --- | --- |
| 01 | PostGIS geospatial search | Core | Postgres / PostGIS | [guide](docs/features/01-postgis-geo-search.md) |
| 02 | ClickHouse ingestion pipeline | Core | OLAP / event ingest | [guide](docs/features/02-clickhouse-ingestion.md) |
| 03 | SvelteKit agent dashboard | Core | SvelteKit + OLAP reads | [guide](docs/features/03-svelte-agent-dashboard.md) |
| 04 | AI listing-description generator | Core | LLM structured output + compliance | [guide](docs/features/04-ai-listing-description.md) |
| 05 | AI lead triage + scoring | Advanced | Event-driven AI + model tiering | [guide](docs/features/05-ai-lead-triage.md) |
| 06 | AI "chief of staff" assistant | Advanced | Agentic tool-use loop | [guide](docs/features/06-ai-assistant.md) |
| 07 | Event-driven fan-out (Kafka) | Advanced | Distributed messaging | [guide](docs/features/07-event-driven-fanout.md) |
| 08 | Saved searches + notifications | Core | Standing-query matching | [guide](docs/features/08-saved-search-notifications.md) |
| 09 | Mobile lead inbox + push | Core | Expo / React Native | [guide](docs/features/09-mobile-lead-inbox.md) |
| 10 | MLS ingestion + dedup | Advanced | Data pipeline + entity resolution | [guide](docs/features/10-mls-ingestion-dedup.md) |

---

## Where each feature lives

| # | Primary files to edit | Currently |
| --- | --- | --- |
| 01 | `apps/api/src/routes/search.ts`, `apps/api/src/lib/listing-repo.ts` | non-geo fallback (ignores bbox/near/polygon) |
| 02 | `apps/api/src/events/handlers.ts`, `apps/api/src/db/clickhouse.ts`, `infra/clickhouse/01_schema.sql` | consumers are no-ops (seed pre-loads sample rows) |
| 03 | `apps/api/src/routes/analytics.ts`, `apps/dashboard/src/**` | `/analytics/*` return 501; dashboard cards are placeholders |
| 04 | `apps/api/src/routes/ai.ts`, `apps/api/src/lib/anthropic.ts` | 501 |
| 05 | `apps/api/src/events/handlers.ts`, `apps/api/src/lib/anthropic.ts`, `services/ml` | `lead.captured` consumer is a no-op |
| 06 | `apps/api/src/routes/ai.ts` | 501 |
| 07 | `apps/api/src/events/bus.ts`, `apps/api/src/events/handlers.ts`, `docker-compose.yml` (`events` profile) | `KafkaEventBus` throws Not-implemented |
| 08 | `apps/api/src/routes/saved-searches.ts`, `apps/api/src/events/handlers.ts` | 501; `listing.created` matcher is a no-op |
| 09 | `apps/mobile/**`, `apps/api` (new `GET`/`PATCH /leads/:id`) | inbox lists leads; detail + push are TODO |
| 10 | `apps/api/src/routes/ingest.ts`, `infra/sample-feed.json` | 501 |

## Suggested path

1. **01 → 02 → 03** — the data spine: make search geo-aware, get events into
   ClickHouse, then read them on the dashboard.
2. **04 → 05 → 06** — the AI surface (S.MPLE-style): copy generation, lead
   triage, then the tool-using assistant. Needs `ANTHROPIC_API_KEY` in `.env`.
3. **07 → 08 → 09 → 10** — go distributed (real broker), standing queries,
   mobile push, and the ingestion/dedup pipeline.

## How to verify

Each guide ends with **acceptance criteria** — concrete `curl` commands or SQL
with expected output. A quick smoke test that the spine is alive:

```bash
curl -s http://localhost:8787/health
curl -s "http://localhost:8787/listings?listingType=sale&minBeds=2" | head -c 400
```
