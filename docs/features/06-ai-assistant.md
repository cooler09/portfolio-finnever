# Feature 06 — AI chief-of-staff assistant (Claude tool use)

**Goal:** `POST /ai/assistant` answers an agent's natural-language question by calling tools over the real listings + leads data — the S.MPLE "AI chief of staff" pattern.
**Difficulty:** Advanced
**Primary skill:** agentic tool-use loop (Claude tool calling grounded in your DB)

## Why this matters

Finnever pitches itself as an AI-native brokerage: the tagline is a media-and-technology company that happens to sell NYC real estate, and the promise to agents is an assistant that actually *does the work* over live data. That is exactly what Serhant markets S.MPLE as — "the first Large Action Model in real estate," an AI chief of staff that answers questions and takes actions against the brokerage's own systems rather than a generic chatbot bolted on the side.

The interview signal here is whether you know **when to reach for an agent at all**, and how to build one that doesn't hallucinate. A single `messages.create` call can summarize a listing. It cannot answer "how many active 2-bed condos under $1.5M are there, and which neighborhood has the most?" — that requires *querying*, *counting*, and *aggregating* over data the model has never seen. The right pattern is a tool-use loop: the model decides which of your DB-backed tools to call, you execute them, and the model composes a grounded answer from the results. Every number in the answer traces back to a SQL query, not the model's imagination. That grounding — plus the read-vs-write tool discipline that keeps an "action model" from doing something destructive unsupervised — is the whole game.

## Where in the code

- **Edit:** `apps/api/src/routes/ai.ts` — the `ai.post('/assistant', ...)` handler. Today it returns `notImplemented(c, 'AI chief-of-staff assistant (Feature 06)', ...)` (HTTP 501).
- **Back the tools with existing functions (do not reinvent):**
  - `apps/api/src/lib/listing-repo.ts` — `listListings(params)` (returns `{ results, total }`) and `getListing(id)` (returns `ListingDetail | null`). Note `listListings` already filters on `listingType`, `propertyType[]`, `minPrice`/`maxPrice` (cents), `minBeds`/`minBaths`, `neighborhood`, `q`, plus `limit`/`offset`.
  - The recent-leads query behind `GET /leads?agentId=...` — factor it into a small helper you can call from a tool (or call the same `query(...)` from `apps/api/src/db/postgres.js`).
  - A small **market-stats** query you add here — a `GROUP BY neighborhood` aggregate for counts/median price. There is no existing helper; write one narrow SQL query.
- **Anthropic client:** `apps/api/src/lib/anthropic.ts` — `getAnthropic()` and `MODELS` (`MODELS.assistant = 'claude-opus-4-8'`). Guard with `hasAnthropicKey`; the route should 503/501 gracefully when the key is absent (mirror the `ai.get('/health')` pattern already in the file).
- **HTTP helpers:** `apps/api/src/lib/http.ts` — `badRequest` for a missing `message` body field.
- **Prices are integers in CENTS** everywhere. `$1.5M` = `150_000_000`. Convert in the tool layer or instruct the model in the system prompt; do not let a raw dollar number reach a `list_price` comparison.

## Build it

1. **Validate the request.** Body is `{ message: string, agentId?: string }`. Reject an empty `message` with `badRequest`. `agentId` scopes any lead tool (see guardrails).

2. **Define the tool surface with `input_schema`.** Keep it small, read-only, and each tool description prescriptive about *when* to call it. Prices in cents.

   ```ts
   const tools = [
     {
       name: 'search_listings',
       description:
         'Search active NYC listings by structured filters. Use for questions ' +
         'about how many / which listings match criteria. Prices are in CENTS.',
       input_schema: {
         type: 'object',
         properties: {
           listingType: { type: 'string', enum: ['sale', 'rental'] },
           propertyType: { type: 'array', items: { type: 'string' } },
           minPriceCents: { type: 'integer' },
           maxPriceCents: { type: 'integer' },
           minBeds: { type: 'integer' },
           neighborhood: { type: 'string' },
         },
         additionalProperties: false,
       },
     },
     { name: 'get_listing', description: 'Fetch one listing by id.', /* { id } */ },
     { name: 'list_agent_leads', description: 'Recent leads for the asking agent only.', /* { agentId } */ },
     { name: 'market_stats', description: 'Aggregate counts / median price grouped by neighborhood.', /* { neighborhood? } */ },
   ] as const;
   ```

   Design note: `search_listings` returns a **compact** result (count + a trimmed list — id, neighborhood, beds, price), not full `ListingDetail` objects. You are feeding the model just enough to answer and cite; dumping full records burns tokens and context for no gain.

3. **Write `market_stats` as a narrow aggregate.** This is the one new query. Group by neighborhood over active statuses:

   ```sql
   SELECT p.neighborhood,
          count(*)::int                              AS n,
          percentile_cont(0.5) WITHIN GROUP (ORDER BY l.list_price)::bigint AS median_cents
   FROM listings l
   JOIN properties p ON p.id = l.property_id
   WHERE l.status IN ('active','coming_soon','pending','contingent')
     AND ($1::text IS NULL OR p.neighborhood = $1)
     AND ($2::int  IS NULL OR p.beds >= $2)
   GROUP BY p.neighborhood
   ORDER BY n DESC;
   ```

   Accept optional filters (neighborhood, minBeds, price bounds) so the model can ask "which neighborhood has the most 2-bed condos under $1.5M" in one call.

4. **Run the tool-use loop** with `MODELS.assistant`, adaptive thinking, and high effort. Create, then loop while `stop_reason === 'tool_use'`: execute each `tool_use` block against your DB helpers, append the assistant message, then a user message of `tool_result` blocks, and repeat until `end_turn`.

   ```ts
   const client = getAnthropic();
   const messages: Anthropic.MessageParam[] = [{ role: 'user', content: message }];
   const trace: Array<{ name: string; input: unknown }> = [];

   for (let hop = 0; hop < 8; hop++) {
     const res = await client.messages.create({
       model: MODELS.assistant,
       max_tokens: 4096,
       thinking: { type: 'adaptive' },      // Opus 4.8: adaptive only — NO budget_tokens
       output_config: { effort: 'high' },   // low | medium | high | xhigh | max
       system: SYSTEM,                       // grounding + cents + scope rules
       tools,
       messages,
     });

     if (res.stop_reason !== 'tool_use') {
       const text = res.content.find((b) => b.type === 'text');
       return c.json({ answer: text?.text ?? '', trace });
     }

     messages.push({ role: 'assistant', content: res.content });
     const results: Anthropic.ToolResultBlockParam[] = [];
     for (const block of res.content) {
       if (block.type !== 'tool_use') continue;
       trace.push({ name: block.name, input: block.input });
       const out = await runTool(block.name, block.input, { agentId }); // your dispatch
       results.push({ type: 'tool_result', tool_use_id: block.id, content: JSON.stringify(out) });
     }
     messages.push({ role: 'user', content: results }); // ALL results in ONE user message
   }
   ```

   Key facts to get right (older patterns will 400 on `claude-opus-4-8`):
   - Adaptive thinking only: `thinking: { type: 'adaptive' }`. **Do not** pass `budget_tokens` (removed → 400). **Do not** prefill the assistant turn (400).
   - Effort lives inside `output_config`, not top-level.
   - Return **all** `tool_result` blocks from one assistant turn in a **single** user message — splitting them trains the model to stop making parallel calls. On a tool failure, still return a `tool_result` with `is_error: true`; don't drop it.
   - Cap the loop (e.g. 8 hops) so a confused model can't spin forever.

5. **Return the final text plus the tool trace.** Response shape: `{ answer: string, trace: [{ name, input }, ...] }`. The trace is what makes the answer auditable — it shows the interviewer (and the agent) exactly which queries produced the number.

6. **SDK tool runner as an alternative.** The manual loop above is worth writing once to understand the mechanics, but the SDK ships a beta tool runner (`client.beta.messages.toolRunner(...)` with `betaZodTool`) that drives the loop for you — define each tool with a Zod `inputSchema` + a `run` function and `await` the runner. Prefer the manual loop when you need the approval gate for write tools (below) or custom logging; prefer the runner for terse read-only assistants.

### Guardrails (the part interviewers actually probe)

- **Read-only by default.** Every tool above only `SELECT`s. An "action model" that can email a lead or change a price is powerful and dangerous — those belong behind an explicit **confirmation** step, not the autonomous loop. If you add a write tool (`create_lead_task`, `send_intro_email`), do not execute it inline: return a `tool_result` that says "pending confirmation," surface the proposed action to the caller, and only run it on a second, explicit approval request. This is why you keep the **manual** loop for write paths.
- **Never expose PII beyond the asking agent's scope.** `list_agent_leads` must filter `WHERE agent_id = $agentId` using the `agentId` from the request — never a value the model chose. Lead emails/phones are the asking agent's leads only. Enforce this in `runTool`, not in the prompt; a prompt instruction is not a security boundary.
- **Ground everything in tools.** The system prompt should tell the model: answer only from tool results, state counts as returned, and say "I don't have that data" rather than guessing. Prices are in cents — divide by 100 for display, and convert user dollar figures to cents before filtering.

## Acceptance criteria

Assumes the API is running on `:8787` with `ANTHROPIC_API_KEY` set and the seed data loaded.

1. **The headline question answers correctly via tool calls:**

   ```bash
   curl -s localhost:8787/ai/assistant \
     -H 'content-type: application/json' \
     -d '{"message":"How many active 2-bed condos under $1.5M are there, and which neighborhood has the most?"}' | jq
   ```

   Expect `{ answer, trace }` where `answer` contains a concrete count and a neighborhood, and `trace` shows at least one `search_listings` or `market_stats` call. The number must be *right*.

2. **Verify the count independently** against the working listings endpoint — same filters, cents for price:

   ```bash
   curl -s 'localhost:8787/listings?propertyType=condo&minBeds=2&maxPrice=150000000&pageSize=1' | jq '.total'
   ```

   The `total` here must equal the count in the assistant's answer.

3. **Empty message is rejected:**

   ```bash
   curl -s -o /dev/null -w '%{http_code}\n' localhost:8787/ai/assistant \
     -H 'content-type: application/json' -d '{}'      # → 400
   ```

4. **Lead scope is enforced.** A question about leads without an `agentId` returns no lead PII; with `agentId`, the trace's `list_agent_leads` input carries that same id and results are limited to that agent.

## Stretch goals

- **Confirmed write action.** Add `create_lead_followup_task` behind the two-step confirmation flow; return the pending action, accept `{ confirm: true, actionId }` on a follow-up call.
- **Stream the answer.** Switch the final turn to `client.messages.stream(...)` + `.finalMessage()` and SSE the text to the caller so long answers render progressively.
- **Cache the tool + system prefix.** Put `cache_control: { type: 'ephemeral' }` on the last (stable) system block so multi-hop loops reuse the tools+system prefix instead of re-billing it every hop.
- **Emit an event.** Publish an `assistant.queried` event on the bus (`makeEvent` + `bus.publish`) so you can later analyze what agents ask.
- **`market_stats` medians in the UI.** Feed the aggregate into a neighborhood leaderboard on the web portal.

## Interview talking points

- **Agent vs single call:** a single `messages.create` answers from what's in the prompt; an agent is justified when the answer requires *querying, counting, or aggregating* over data the model can't see. "How many / which / where most" is the tell — reach for tools, not a bigger prompt.
- **Tool surface design (read vs write):** read-only tools run autonomously; side-effecting tools sit behind a confirmation gate. Reversibility is the criterion — a `SELECT` is safe to auto-run, a `send_email` is not.
- **Grounding beats hallucination:** every figure in the answer traces to a tool result, and the returned `trace` makes that auditable. The system prompt forbids answering from memory.
- **Adaptive thinking + effort:** `claude-opus-4-8` uses `thinking: { type: 'adaptive' }` (no `budget_tokens`) and `output_config: { effort: 'high' }` — the model decides how much to reason per hop, which is what you want for variable-difficulty questions.
- **Scope enforcement is code, not prompt:** PII filtering (`agent_id = $agentId`) lives in the tool handler with a server-trusted id; a prompt instruction is not a security control.
- **The LAM / AI-chief-of-staff framing:** this is the S.MPLE "Large Action Model" pattern — an assistant grounded in the brokerage's own systems that answers and (with confirmation) acts, versus a generic chatbot with no access to live data.
