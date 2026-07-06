# Why this stack — the Finnever architecture study doc

**Purpose:** the "defend every box on the diagram" reference for the Finnever interview. For each technology: *what it is*, *why a fast-moving proptech picks it*, and *what an interviewer will probe*. Ends with a synthesis and the honest tensions a senior engineer must be ready to own.

Finnever is a **media-and-technology company that sells NYC real estate** — a rebrand of the Serhant/proptech playbook. The stack is chosen for one thing above all: **ship AI-native features fast, across web, mobile, and data, without the surfaces drifting out of sync.** Every decision below rolls up to that.

The through-line: **one typed contract (`@finnever/types`), an event bus (`apps/api/src/events/bus.ts`) between the transactional and analytical worlds, and deliberately boring, well-documented infra so an AI pair-programmer is a force multiplier rather than a liability.**

---

## Postgres + PostGIS — the OLTP source of truth

**What it is.** Postgres is the relational, ACID, row-store database of record. PostGIS is the extension that makes geometry a **first-class, indexable column type** (`geometry(Point, 4326)`) with a GiST spatial index and a library of `ST_*` functions. In this repo it backs `infra/postgres/01_schema.sql`: `offices`, `agents`, `buildings`, `properties` (with `geom` + `properties_geom_gix`), `listings` (`list_price BIGINT` cents, provenance `source_mls`/`source_key` with a `UNIQUE` constraint), `media`, `price_history`, `users`, `saved_searches` (`criteria JSONB`), `leads`.

**Why a fast-moving proptech picks it.**
- **One database does three jobs.** Relational integrity for the listing graph (a listing belongs to a property belongs to a building), **geo** for the map ("active listings in this viewport"), and **JSONB** for the messy, schema-drifting reality of MLS/IDX feeds — all without adding a second datastore on day one.
- **Geo as a real query, not an afterthought.** A GiST index on `properties.geom` turns "listings within this polygon / bbox / radius" into an index-assisted query. You reach for Elasticsearch only when you've *proven* Postgres isn't enough — for NYC-sized inventory it is (see `docs/features/01-postgis-geo-search.md`).
- **JSONB for ingestion.** Feeds arrive dirty and inconsistent. You land the raw payload in JSONB, then normalize into typed columns on your own schedule — messy input, clean core.
- **Money as integers.** `list_price` is `BIGINT` **cents**. No floats for money, ever — the schema enforces the discipline the whole codebase relies on.

**What an interviewer will probe.**
- *"Why not a dedicated search engine for the map?"* — Answer with data size and the GiST/`&&`/`ST_DWithin` story; know when the answer flips (relevance ranking, full-text + geo + facets at scale).
- *SRID and units* — 4326 is lng/lat degrees; casting to `geography` gives true meters for radius. Getting `ST_DWithin(geography)` vs degree-space wrong is the classic tell.
- *JSONB tradeoffs* — flexible but unindexed-by-default and easy to abuse; when do you promote a JSON field to a real column (query frequency, constraints, joins)?
- *The `UNIQUE(source_mls, source_key)` provenance key* — how you make re-ingesting the same feed idempotent (upsert on conflict) rather than duplicating listings.

---

## ClickHouse — the columnar OLAP warehouse

**What it is.** A column-oriented, MergeTree-based analytics database built for fast aggregation over huge append-only event streams. In this repo it's `infra/clickhouse/01_schema.sql`, database `finnever_analytics`, tables `listing_views` and `lead_events` (both `MergeTree`).

**Why a fast-moving proptech picks it.**
- **The right tool for the analytical questions.** "Views per listing over 30 days," "lead funnel by channel," "agent performance summary" are `GROUP BY` / time-bucket scans over millions of rows. A column store reads only the columns a query touches and aggregates them orders of magnitude faster than row-store Postgres would.
- **Complementary, not a replacement.** Postgres owns the *truth* (a listing, a lead — the mutable current state). ClickHouse owns the *history* (every view, every lead event — the immutable stream). Neither replaces the other.
- **Bridged by events.** The two worlds are joined by the bus: when the API publishes `listing.viewed` or `lead.captured`, an analytics consumer (`apps/api/src/events/handlers.ts`) writes a row into ClickHouse. Postgres never talks to ClickHouse directly — the event is the seam.

**What an interviewer will probe.**
- *"Why two databases?"* — OLTP vs OLAP; write-and-read-single-row vs scan-and-aggregate. Be able to say what breaks if you force analytics onto Postgres (table bloat, index churn, vacuum pressure) or truth onto ClickHouse.
- **Weaknesses — say them first.** ClickHouse has **no real transactions**, **poor single-row updates/deletes** (mutations are async, heavy — it's append-optimized), and eventual-consistency quirks around merges. You never make it your source of truth for exactly these reasons.
- *At-least-once ingestion* — since events can be redelivered, how do you keep counts honest? (`event_id` as a dedup key; `ReplacingMergeTree` or dedup-at-query-time.)
- *Consistency window* — Postgres commit and the ClickHouse row aren't atomic. What lag is acceptable for analytics, and how does the outbox pattern bound it?

---

## Hono — the Web-Standard API framework

**What it is.** A tiny, fast, TypeScript-native web framework built on **Web Standard APIs** (`Request`/`Response`, `fetch`). In this repo it's `@finnever/api`, running on `@hono/node-server` at port 8787, with typed routes, a shared context, and helpers in `apps/api/src/lib/http.ts` (`notImplemented`/`badRequest`/`notFound`).

**Why a fast-moving proptech picks it.**
- **Edge-friendly by construction.** Because it speaks Web Standards, the same handler code runs on Node, Cloudflare Workers, Deno, Bun, and Azure's edge — you're not locked to a Node-only runtime the way Express is.
- **TS-native ergonomics.** First-class typed context and middleware, tiny bundle, fast cold starts — the cold-start point matters the moment any route runs at the edge or in a serverless function.
- **vs Express/Fastify.** Express is the incumbent but is callback-era, untyped-by-default, and Node-bound. Fastify is fast and schema-friendly but still Node-centric. Hono's bet is that the runtime-portable, Web-Standard future is where a greenfield 2020s API should start.

**What an interviewer will probe.**
- *The edge-vs-regional-DB nuance.* Running the API "at the edge" sounds great until it needs Postgres — which lives in **one** region. An edge handler that opens a TCP connection to a distant Postgres pays a round-trip tax that can erase the edge win. The honest answer: put **latency-sensitive, DB-light** work (auth, routing, cache reads, personalization) at the edge, and keep **DB-heavy** work regional near the database. Finnever runs the API on `@hono/node-server` regionally for exactly this reason — Hono keeps the *option* of the edge open without forcing it.
- *Why not just Next.js API routes?* — separation of the public portal (SSR/SEO) from the API (also serves mobile + the SvelteKit dashboard). One API, many clients.
- *Middleware and error shape* — how the `http.ts` helpers keep every route returning a consistent envelope.

---

## TypeScript end-to-end + Python for ML/data

**What it is.** TypeScript is the language of the shared types, the API, and every frontend. Python (the ML service on `ML_PORT` 8000) owns model training, scoring, and data-science work that lives in the PyData ecosystem.

**Why a fast-moving proptech picks it.**
- **TS end-to-end buys a single contract.** `@finnever/types` (zod schemas + inferred types) is authored once and imported by the API, the Next portal, the SvelteKit dashboard, and the Expo app. A change to a schema is a compile error everywhere it's now wrong — the whole system moves in lockstep.
- **Python where Python wins.** Lead scoring, embeddings, comps/valuation models, notebooks — the tooling (pandas, scikit-learn, PyTorch, the whole PyData stack) simply doesn't have a TS equivalent worth fighting. You use the right language for modeling.
- **The seam is HTTP + events, not a shared codebase.** TS calls the Python service over HTTP; results flow back and (often) re-enter as events (`lead.scored`). The two languages never share source — they share the *contract shape* and the bus.

**What an interviewer will probe.**
- *"Why pay the two-language tax?"* Name the cost honestly: duplicated model shapes across the TS↔Python boundary, two toolchains/CI lanes, two dependency worlds, context-switching. Then justify it — forcing ML into TS or web into Python is a bigger tax.
- *How the contract stays in sync across the language gap* — zod on the TS side, Pydantic (or generated schemas) on the Python side; the event payloads (`lead.scored`) as the agreed interface.
- *Where the boundary sits* — sync HTTP call vs async event. Scoring a lead is a great async/event job; a user-facing autocomplete might need sync.

---

## Next.js — the public portal

**What it is.** React's production framework: file-system routing, Server Components, SSR/SSG/ISR, image optimization. In this repo it's `@finnever/web` (Next.js 15, port 3000), the **editorial-luxury public marketplace** — the paper/ink/terracotta brand surface buyers actually see.

**Why a fast-moving proptech picks it.**
- **SEO is existential for a public portal.** Real-estate discovery starts in Google. Listing and neighborhood pages must be server-rendered with clean metadata and fast first paint — Next's SSR/ISR is built for exactly this. A client-only SPA would be invisible to the search traffic that feeds the funnel.
- **ISR for listing pages.** Listings change but not every second. Incremental Static Regeneration serves cached HTML and revalidates on a cadence (or on a `listing.price_changed` event) — CDN-fast pages that still stay fresh.
- **Skill alignment with React Native.** Choosing React on web means the portal and the Expo agent app share a mental model, component patterns, and hooks — one team, one paradigm.

**What an interviewer will probe.**
- *SSR vs SSG vs ISR vs client* — which rendering strategy per page and why (listing detail = ISR; search results = dynamic/SSR; marketing = static).
- *Server Components vs Client Components* — where the data fetch lives, what ships to the browser, how you avoid shipping the whole API client to the client.
- *Cache invalidation* — how a price change in Postgres reaches the CDN-cached page (event-driven revalidation is the strong answer).
- *Consuming `@finnever/types`* — the portal validates API responses against the same zod schemas the API produced them from.

---

## SvelteKit — the internal agent dashboard

**What it is.** A compile-time UI framework (Svelte) with a full app framework (SvelteKit): less runtime, less boilerplate, reactive by language rather than by hooks. In this repo it's the **internal agent-facing dashboard** (see `docs/features/03-svelte-agent-dashboard.md`) — leads, listing performance, the working tools agents use.

**Why a fast-moving proptech picks it.**
- **Leaner surface for an internal tool.** The dashboard isn't SEO-critical and isn't public — it's a logged-in productivity app. Svelte's smaller bundles, simpler reactivity, and lower ceremony make internal CRUD-and-charts screens fast to build and fast to run.
- **A deliberate skills bet.** Using SvelteKit here (rather than a second Next app) is a conscious choice to keep the internal tool lightweight and to practice a second framework — but it must be defended, not hand-waved.

**What an interviewer will probe.**
- **The honest tension: two web frameworks.** This is the sharpest question in the whole stack. Be ready: the public portal and the internal dashboard have *genuinely different* requirements (SEO/SSR/scale vs lean/authenticated/productivity), and both consume the same `@finnever/types` contract and the same Hono API, so the *contract* — not the framework — is the unifying layer. The cost is real (two build setups, two component idioms, split team knowledge). A senior owns that cost out loud and says when they'd consolidate (small team, shared design system pressure → collapse to one framework).
- *Reactivity model* — Svelte's compile-time reactivity vs React's runtime reconciliation; runes vs hooks.
- *Data loading* — SvelteKit `load` functions and how they hit the same API the portal does.

---

## Expo / React Native — the agent mobile app

**What it is.** React Native (React that renders native iOS/Android) plus Expo, the managed toolchain (build, OTA updates, native APIs) that removes most of the native-build pain. Finnever's agents live on their phones — showings, lead follow-up, listing edits from the field.

**Why a fast-moving proptech picks it.**
- **Agents are mobile-first.** A real-estate agent's job happens walking through apartments and texting leads, not at a desk. The high-value workflows (respond to a hot lead, update a listing, check today's showings) must be native and pocket-sized.
- **Code and skill reuse with React.** Sharing React with the Next portal means shared hooks, patterns, business logic, and — crucially — the same `@finnever/types` contract (`EXPO_PUBLIC_API_URL` points at the same Hono API). One paradigm spanning web and mobile.
- **OTA updates.** Expo pushes JS-layer updates over-the-air without an App Store review cycle — for a fast-moving product, shipping a fix to agents *today* instead of in a week is a real competitive edge.

**What an interviewer will probe.**
- *What OTA can and can't do* — JS/asset updates ship instantly; native-module changes still require a store submission. Know the line.
- *Where code sharing actually pays off* — types and business logic share cleanly; UI components largely don't (RN primitives ≠ DOM). Overselling "write once run everywhere" is a red flag.
- *Offline / flaky field networks* — optimistic updates, queued writes, and how those reconcile through the API.

---

## Azure — the cloud

**What it is.** Microsoft's enterprise cloud. Finnever's target: Postgres (Flexible Server), **Event Hubs** as the message bus, and **Azure OpenAI** for hosted models — alongside the Anthropic path already wired in `apps/api/src/lib/anthropic.ts`.

**Why a fast-moving proptech picks it.**
- **Enterprise and compliance gravity.** Real estate touches PII, financial data, and (via brokerages) regulated relationships. Azure's compliance posture, identity (Entra/AD), and enterprise agreements are what a company selling into that world is expected to run on.
- **Event Hubs is Kafka-compatible.** It speaks the Kafka protocol, so the event architecture (`KAFKA_BROKERS` in env) can target a managed Azure service without rewriting producers/consumers — you swap the in-memory bus driver for Event Hubs in production and the app code barely changes.
- **Azure OpenAI for governed AI.** Model access inside the enterprise boundary (data residency, private networking, content filtering) that a regulated buyer will demand.

**What an interviewer will probe.**
- *Why Azure over AWS/GCP?* — usually organizational/compliance/existing-agreement gravity, not raw feature parity. Say that plainly.
- *Event Hubs vs raw Kafka* — managed vs self-run; where the Kafka-protocol compatibility leaks (consumer group semantics, partition counts).
- *Multi-provider AI* — the repo abstracts Anthropic behind a helper; how would you put Azure OpenAI behind the same seam so model choice is a config decision, not a code rewrite?

---

## Event-driven architecture — the nervous system

**What it is.** Instead of services calling each other directly, they publish **facts** ("this happened") to a bus and interested consumers react. In this repo: `apps/api/src/events/bus.ts` (in-memory `EventEmitter` by default, `EVENT_BUS_DRIVER`-swappable), `makeEvent(type, key, data)`, `bus.publish`/`subscribe`, consumers wired in `apps/api/src/events/handlers.ts`. Events are the `FinneverEvent` discriminated union in `@finnever/types`: `listing.created`, `listing.price_changed`, `listing.status_changed`, `lead.captured`, `lead.scored`, `listing.viewed`, `listing.saved` — each `{ id, type, key, occurredAt, version, data }`.

**Why a fast-moving proptech picks it.**
- **Fan-out and decoupling.** One `lead.captured` event triggers *many* independent reactions — write to ClickHouse, kick off Python scoring, notify the agent, update a dashboard — without the `POST /leads` handler knowing or caring who's listening. New reactions are new subscribers, not edits to the write path.
- **It's the seam between Postgres and ClickHouse.** The only sane way to keep an OLTP truth store and an OLAP warehouse in sync is a stream of facts. The event *is* the integration.
- **Versioned payloads.** Every event carries `version` — so consumers can evolve independently and you can change a payload shape without breaking every listener at once.

**What an interviewer will probe.**
- **The outbox pattern.** The dangerous bug: you commit to Postgres, then the process dies before publishing the event → the analytics world never learns. The fix is the **transactional outbox** — write the event row *in the same DB transaction* as the state change, and a separate relay publishes it. Naming this unprompted signals seniority.
- **At-least-once + idempotency.** Real buses redeliver. Consumers **must** be idempotent — dedup on `event.id`, `UNIQUE` constraints (like `source_mls`/`source_key`), or upserts. "Exactly-once" is mostly a myth; "at-least-once + idempotent consumers" is the real design.
- *Ordering and keys* — the event `key` (e.g. listing id) is what a partitioned bus uses to keep per-entity order. What breaks if two `listing.price_changed` events for one listing land out of order?
- *In-memory vs durable* — the default `EventEmitter` bus loses events on restart and doesn't cross processes; production needs Event Hubs/Kafka. Know exactly what the swap changes (durability, replay, multi-consumer).

---

## Spec-driven development — the zod contract

**What it is.** The API contract is defined **once**, as data, in `@finnever/types`: zod schemas that both **validate at runtime** and **infer TS types at compile time**. Domain models (`Listing`, `Lead`, `Property`, …), the `FinneverEvent` union, and the search shapes (`SearchQuery`, `SearchResults`, `MapCluster`) all live there and are imported by every surface.

**Why a fast-moving proptech picks it.**
- **One source of truth keeps every surface in lockstep.** The Hono API, the Next portal, the SvelteKit dashboard, and the Expo app all import the *same* schemas. Change `Listing` and every consumer that's now wrong fails to compile — drift is caught at build time, not by a user.
- **Runtime *and* compile-time from one definition.** zod validates untrusted input (feed payloads, request bodies) at the boundary *and* generates the static types — you don't hand-maintain a parallel `interface`.
- **The contract is the API design.** Designing the schemas first (`SearchQuery` coercions, event payloads) forces the interface decisions up front, before four clients hard-code assumptions.

**What an interviewer will probe.**
- *Runtime validation vs static types* — why TS interfaces alone are insufficient (they evaporate at runtime; feeds and requests lie). zod gives you both from one line.
- *Contract evolution* — how you add a field without breaking old clients (optional-first, event `version`, tolerant readers).
- *Where validation lives* — at every trust boundary (request in, feed in, cross-service payload), not just once.

---

## AI-assisted coding workflows — why the stack is shaped this way

**What it is.** The deliberate design principle underneath all of the above: the stack is **typed, spec-anchored, and documented** so that an AI coding assistant is a **force multiplier**, not a source of subtle bugs.

**Why a fast-moving proptech picks it.**
- **Types and specs are guardrails for AI.** When `@finnever/types` defines the contract, an assistant generating a new route or client has an unambiguous target — the compiler and zod reject hallucinated shapes immediately. Strong typing turns "the AI wrote plausible-looking wrong code" into a build error.
- **Conventions make generation predictable.** Consistent patterns (the `http.ts` helpers, the `makeEvent` + `bus.publish` flow, the repo functions, feature docs in `docs/features/`) give an assistant a template to imitate — so generated code lands *in-convention* instead of inventing a fifth way to do the same thing.
- **The docs are context.** `docs/features/NN-*.md` and this file exist partly so a human *and* an AI can load the "why" before touching the "how."

**What an interviewer will probe.**
- *"How do you keep AI-generated code safe?"* — strict TS + `noUncheckedIndexedAccess`, zod at the boundaries, a shared contract, and a review culture. The type system is the safety net.
- *Where AI helps least* — novel architecture decisions, the security-sensitive seams, the genuinely ambiguous product calls. Know the boundary.
- *How the stack was chosen with AI in mind* — boring, well-typed, heavily-conventional tech is *easier* to co-write with AI than clever, dynamic, under-specified code. That's a feature, not an accident.

---

## Synthesis — the one-paragraph version

Finnever is built to **ship AI-native real-estate features fast across web, mobile, and data without the surfaces drifting apart.** Postgres+PostGIS is the ACID, geo-capable source of truth; ClickHouse is the columnar warehouse for the analytical questions; the two are joined not by a fragile direct link but by an **event stream** (`@finnever/types`' `FinneverEvent` union over the bus in `apps/api/src/events/`). A **single zod contract** in `@finnever/types` binds the Hono API, the SEO-critical Next portal, the lean SvelteKit agent dashboard, and the Expo mobile app so a schema change ripples out as compile errors rather than production incidents. TypeScript spans the whole product surface; Python owns ML where its ecosystem is unbeatable; Azure provides the enterprise/compliance home with Event Hubs (Kafka-compatible) as the production bus and Azure OpenAI as a governed model path beside Anthropic. The whole thing is deliberately typed, spec-anchored, and documented so an AI pair-programmer accelerates rather than endangers it.

## The honest tensions a senior must defend

- **Two web frameworks (Next.js + SvelteKit).** Justified by genuinely different requirements — public/SEO/SSR vs internal/lean/authenticated — and unified by the shared contract and API, *not* the framework. The cost is real (two toolchains, two idioms, split knowledge); name the point at which you'd consolidate.
- **Two backend languages (TypeScript + Python).** Justified because forcing ML into TS or web into Python is a worse tax than the boundary. The cost is duplicated shapes across the language gap and two toolchains; the mitigation is a shared contract shape and the event bus as the seam.
- **In-memory bus in dev vs durable bus in prod.** The default `EventEmitter` is convenient but loses events and can't cross processes — production needs Event Hubs/Kafka plus the outbox pattern and idempotent consumers. Know exactly what the swap buys and costs.
- **Edge-capable API against a single-region database.** Hono *can* run at the edge, but Postgres is regional — put DB-light work at the edge, DB-heavy work near the data, and don't pretend "edge everything" is free.

**The meta-point for the interview:** every one of these is a *tradeoff owned on purpose*, tied back to shipping AI-native features fast without drift. A senior doesn't defend the stack as perfect — they defend it as **deliberate**, and they know the conditions under which each choice would flip.
