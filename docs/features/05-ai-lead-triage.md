# Feature 05 — AI Lead Triage + Scoring

**Goal:** When a lead is captured, automatically score and route it via an event-bus consumer — before a human ever opens the CRM.
**Difficulty:** Advanced
**Primary skill:** Event-driven AI + cost-aware model choice (cheap classifier for volume, LLM for nuance).

---

## Why this matters

In residential real estate, speed-to-lead is the whole game: the agent who responds first usually wins the client, and response quality drops off a cliff after the first few minutes. A portal that captures 500 inquiries a day cannot ask a human to read, score, and assign each one. This is exactly the kind of work Serhant/S.MPLE-style proptech automates — an "AI chief of staff" that triages the top of the funnel so licensed agents spend their time on the leads most likely to close.

The interview angle here is **model tiering under cost pressure**. You do NOT reach for Opus to decide whether "just browsing, no rush" is a hot lead — that's a high-volume classification job, and Haiku is ~5x cheaper. You reserve the expensive model for the parts a rules engine genuinely can't read: the free-text `message`. Being able to articulate "Haiku for the classification, transparent rules for the explainable baseline, Opus only where reasoning pays for itself" is the signal that you think about inference economics, not just capability.

The second axis is **event-driven fan-out**: `lead.captured` is published by the leads route; this feature is one independent consumer of it (analytics ingestion is another — Feature 02). One event, many reactions, no coupling.

And the non-negotiable constraint: **fair housing**. Scoring must never use protected-class proxies (race, religion, national origin, familial status, disability, sex — and their proxies like name ethnicity, neighborhood demographics, or language). This is both a legal line (Fair Housing Act) and a great thing to raise unprompted in an interview.

---

## Where in the code

- **`apps/api/src/events/handlers.ts`** — there is already a TODO subscriber on `lead.captured` pointing at this doc:
  ```ts
  // Feature 05 — AI lead triage. Score the lead, emit lead.scored, route to an agent.
  // TODO: call Claude Haiku + rules, then bus.publish(makeEvent('lead.scored', ...)).
  bus.subscribe('lead.captured', () => {
    // docs/features/05-ai-lead-triage.md
  });
  ```
  Today it is a no-op — the lead lands in Postgres with `score`/`score_reason`/`assigned_agent_id` NULL and nothing fans out.
- **`apps/api/src/events/bus.ts`** — gives you `makeEvent(type, key, data)` (validates against the `FinneverEvent` contract) and `bus.publish`. Consumers are isolated: a throw inside your handler is caught and logged, it will not take down the publisher.
- **`apps/api/src/lib/anthropic.ts`** — `getAnthropic()` and `MODELS`. Use `MODELS.fast` (`claude-haiku-4-5`) here, NOT `MODELS.assistant`. Structured output goes through `output_config.format`, not assistant prefill (prefill 400s on current models).
- **`apps/api/src/lib/listing-repo.ts`** — `getListing(id)` returns a `ListingDetail` (listing + property + agent + media) so you can pull `daysOnMarket`, `listPrice`, `listAgentId`, etc.
- **`services/ml`** (optional) — a Python service you can stand up a `POST /score` endpoint on for the transparent rules baseline (`ML_PORT`, default 8000). Wire it up if you want the "explainable rules vs LLM nuance" comparison; skip it and go rules-in-TS if you want to stay in one language.
- The `leads` Postgres table already has `score`, `score_reason` (see `infra/postgres/01_schema.sql`) and an `assigned_agent_id` you can set.

---

## Build it

### 1. Subscribe and load context (idempotently)

Replace the no-op subscriber. Load the lead and its listing before scoring. Consider debouncing/dedup: `lead.captured` could theoretically be delivered twice, and scoring must **converge** — a lead scored twice must land on the same value, not double-assign.

```ts
bus.subscribe('lead.captured', async (e) => {
  if (e.type !== 'lead.captured') return; // narrow the union
  const lead = await getLead(e.data.leadId);
  if (!lead) return;
  if (lead.score !== null) return;        // idempotency guard — already scored
  const listing = await getListing(lead.listingId);
  // ...compute features, score, persist, publish
});
```

### 2. Compute features (fair-housing-safe only)

Derive a small, explainable feature vector. Every input here is behavioral or transactional — none is a protected-class proxy.

```ts
const features = {
  intent: lead.intent,                      // 'buy' | 'rent' | 'sell' | 'tour' ...
  hasPhone: Boolean(lead.phone),
  messageLength: (lead.message ?? '').trim().length,
  priceBand: bandOf(listing.listPrice),     // bucketed, not the raw address
  daysOnMarket: listing.daysOnMarket,
  channel: lead.channel,                    // 'web' | 'email' | ...
};
```

> Do NOT feed name, email domain, spoken language, or neighborhood demographics into the score. If a reviewer asks "could this feature correlate with a protected class?", the honest answer must be no.

### 3. Score — cheap rules baseline, then Haiku for nuance

**Baseline (transparent, ~free):** a deterministic rules pass that anyone can audit. Either call the Python `POST /score` service or inline it in TS.

```ts
// e.g. phone + long, specific message + fresh listing => hotter
let base = 30;
if (features.hasPhone) base += 20;
if (features.messageLength > 120) base += 15;
if (features.intent === 'buy' || features.intent === 'tour') base += 15;
if (features.daysOnMarket < 14) base += 10;
```

**Nuance (Haiku, structured JSON):** the rules can't read whether the free-text message says "pre-approved, cash, can close in 30 days" vs "what's the square footage?". Hand the message to the cheap model with a constrained schema. Note the model choice and the schema-based structured output:

```ts
const client = getAnthropic();
const res = await client.messages.create({
  model: MODELS.fast, // claude-haiku-4-5 — high-volume classification, ~5x cheaper than Opus
  max_tokens: 512,
  system:
    'You score real-estate buyer intent from a short message. ' +
    'NEVER use or infer race, religion, national origin, sex, familial status, ' +
    'disability, or any proxy for them. Judge only purchase readiness and specificity.',
  output_config: {
    format: {
      type: 'json_schema',
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['score', 'band', 'reason'],
        properties: {
          score: { type: 'integer' },                       // 0..100
          band: { type: 'string', enum: ['hot', 'warm', 'cold'] },
          reason: { type: 'string' },
        },
      },
    },
  },
  messages: [{ role: 'user', content: JSON.stringify({ features, message: lead.message }) }],
});
const parsed = JSON.parse(res.content.find((b) => b.type === 'text')!.text);
```

Combine however you can defend: e.g. clamp `0.5 * base + 0.5 * parsed.score`, keep `parsed.reason` as the human-readable `score_reason`. If `ANTHROPIC_API_KEY` is unset (`hasAnthropicKey` is false), fall back to the rules-only score rather than throwing — triage should degrade, not stop.

### 4. Persist and route

Write the score back and pick an assignee. Keep **humans in the loop** — routing here means "suggest/queue for", not "irrevocably hand off". The simplest defensible rule: assign to the listing's own `listAgentId`; a fancier version round-robins hot leads across an office's available agents.

```sql
UPDATE leads
   SET score = $1, score_reason = $2, assigned_agent_id = $3
 WHERE id = $4;
```

### 5. Publish `lead.scored`

Fan the result back onto the bus so the agent dashboard and mobile app can react (toast, push, re-rank the queue). Use `makeEvent` so it's validated against the contract.

```ts
await bus.publish(
  makeEvent('lead.scored', lead.id, {
    leadId: lead.id,
    score,
    band: parsed.band,
    reason: score_reason,
    assignedAgentId,
  }),
);
```

Because Feature 02's ClickHouse consumer also subscribes to `lead.scored`, the score automatically flows into `lead_events` for the funnel analytics — you get that for free by publishing.

---

## Acceptance criteria

1. Capture a lead and confirm it gets scored:
   ```bash
   LID=$(curl -s -XPOST localhost:8787/leads -H 'content-type: application/json' \
     -d '{"listingId":"<real-listing-id>","name":"Test","email":"t@example.com",
          "phone":"+12125550123","message":"Pre-approved, cash, can close in 30 days",
          "intent":"buy","channel":"web"}' | jq -r .id)
   ```
2. The row is populated (score is non-NULL, with a reason and an assignee):
   ```sql
   SELECT score, score_reason, assigned_agent_id FROM leads WHERE id = '<LID>';
   -- expect e.g. 88 | "Cash buyer, pre-approved, explicit 30-day timeline" | <agent uuid>
   ```
3. A `lead.scored` event appears on the bus — the `bus.subscribe('*', …)` observability logger prints:
   ```
   [event] lead.scored key=<LID> v0
   ```
4. **Idempotency:** re-publishing `lead.captured` for the same lead (or replaying) does not change the score or reassign — the guard short-circuits.
5. **Graceful degradation:** with `ANTHROPIC_API_KEY` unset, the lead still gets a rules-only score (non-NULL), just without the LLM nuance.

---

## Stretch goals

- **Round-robin routing** across an office's agents for hot leads, respecting availability, instead of always assigning the listing agent.
- **Confidence + human override:** store the model's `band` and let an agent thumbs-up/down; feed disagreements into an eval set.
- **Prompt caching:** the system prompt is byte-stable across every lead — cache it so you only pay full price on the classification-specific suffix.
- **Batch the cold path:** low-priority leads captured overnight could go through the Batch API at 50% cost instead of the live path.
- **Fair-housing test:** write a test that perturbs only name/email/neighborhood on an otherwise identical lead and asserts the score is unchanged.

---

## Interview talking points

- **Model tiering is a cost decision, not a capability one.** Haiku 4.5 handles 500 classifications/day for a fraction of Opus; you spend the expensive model only where reasoning over free text actually pays for itself. Name the ~5x price gap.
- **Rules for the audit trail, LLM for the nuance.** The transparent rules baseline is what you show a compliance reviewer; the LLM reads the parts rules can't. Keeping both means every score has a defensible, human-readable `reason`.
- **Idempotent consumers are a distributed-systems requirement, not a nicety.** At-least-once delivery is the norm on any real bus (Kafka, SQS); a lead scored twice must converge, so the score/assign step is guarded and deterministic.
- **Event-driven fan-out decouples reactions.** `lead.captured` has multiple independent subscribers (triage here, analytics in Feature 02); none knows about the others, and `lead.scored` fans back out to the dashboard and mobile.
- **Fair housing is a hard boundary.** No protected-class inputs or proxies in the feature vector or the prompt — raise this before you're asked; it signals you understand the regulatory surface of proptech.
- **Humans stay in the loop.** Automated scoring routes and prioritizes; it does not make the final call on a licensed transaction.
