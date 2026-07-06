# Feature 07 — Event-driven fan-out with a real broker (Kafka / Redpanda)

**Goal:** Implement the Kafka driver of the event bus so Finnever's domain events flow through a real broker (Redpanda locally, Azure Event Hubs in prod) instead of the in-process `EventEmitter` — with per-listing ordering, at-least-once delivery, and no dual-write divergence.
**Difficulty:** Advanced
**Primary skill:** Distributed messaging (partitioning, consumer groups, the outbox pattern, idempotency).

---

## Why this matters

Everything in Finnever already fans out through one seam: a route publishes a `FinneverEvent` and independent consumers react (ClickHouse ingestion in Feature 02, AI lead triage in Feature 05, saved-search matching in Feature 08). Today that seam is a `MemoryEventBus` — an `EventEmitter` in the API process. That is genuinely the right default: zero infra, trivially debuggable, and it forces you to design the fan-out *shape* before you pay for a broker. But it has three properties that don't survive contact with production:

1. **It dies with the process.** Publish during a deploy or a crash and the event is gone — no replay, no durability.
2. **It can't fan out across machines.** Two API replicas each have their own emitter; a consumer only sees events published by its own process.
3. **It has no back-pressure or lag visibility.** A slow consumer just blocks or drops.

A real broker fixes all three, and the interview signal is that you know *why* and *when* to make the jump — and can name the hard parts: exactly-once is a myth, ordering is per-partition, and the classic bug is the **dual write** (write Postgres, then publish to Kafka — and crash in between). The industry answer is the **outbox pattern**, and being able to draw it on a whiteboard is the whole point of this feature.

The mapping matters for a proptech shop on Azure: **Redpanda and Azure Event Hubs both speak the Kafka protocol**, so the same `kafkajs` code runs against a local container in dev and a managed, partitioned, retained log in prod. You write the driver once.

---

## Where in the code

- **`apps/api/src/events/bus.ts`** — the `KafkaEventBus` class currently throws:
  ```ts
  class KafkaEventBus implements EventBus {
    async publish(): Promise<void> {
      throw new Error('Kafka event bus not implemented — see docs/features/07-event-driven-fanout.md');
    }
    subscribe(): void { throw new Error(/* … */); }
    async start(): Promise<void> {}
    async stop(): Promise<void> {}
  }
  ```
  The `bus` singleton at the bottom already selects it when the driver is `kafka`:
  ```ts
  export const bus: EventBus =
    env.eventBus.driver === 'kafka' ? new KafkaEventBus() : new MemoryEventBus();
  ```
  Keep the `EventBus` interface (`publish` / `subscribe` / `start` / `stop`) and `makeEvent()` exactly as-is — the routes and `registerConsumers()` must not care which driver is live. Note `subscribe` is synchronous in the interface; for Kafka you register the intent synchronously and connect the real consumer in `start()`.
- **`apps/api/src/events/handlers.ts`** — `registerConsumers()` wires the fan-out map (`listing.viewed`, `lead.captured`, `lead.scored`, `listing.created`). These calls must work unchanged against the Kafka driver.
- **`apps/api/src/env.ts`** — already parses the config you need:
  ```ts
  eventBus: {
    driver: (process.env.EVENT_BUS_DRIVER ?? 'memory') as 'memory' | 'kafka',
    kafkaBrokers: (process.env.KAFKA_BROKERS ?? 'localhost:19092').split(','),
  }
  ```
- **`docker-compose.yml`** — a `redpanda` service under the `events` profile, advertising `OUTSIDE://localhost:19092`. Off by default. Start it with `docker compose --profile events up -d`.
- **`kafkajs`** is already a dependency of `apps/api` — do not add it.
- **`infra/postgres/01_schema.sql`** — where the `outbox` table DDL will live (a migration alongside it, or extend the init script).
- Producers of events today: `POST /leads` (publishes `lead.captured`) and `POST /events/view` (publishes `listing.viewed`). These are your end-to-end test surface.

---

## Build it

### 1. Design the topic + key strategy first

Two viable layouts — pick one and defend it:

- **Topic per event type** (`finnever.listing.viewed`, `finnever.lead.captured`, …). Clean per-type retention/ACLs; consumers subscribe to just what they need. More topics to manage.
- **One topic keyed by `event.key`** (`finnever.events`). Simpler ops; consumers filter by `event.type`. Ordering is global-per-key regardless of type.

Either way, **the message key is the ordering unit.** Use the event's business key — the listing id for `listing.*`, the lead id for `lead.*` — so all events for one listing land on the **same partition** and are consumed **in order**. Kafka only guarantees ordering within a partition, and the key→partition hash is what buys you "price change before status change for listing X" without a global lock.

```ts
// bus.ts — publish
async publish(event: FinneverEvent): Promise<void> {
  const parsed = FinneverEvent.parse(event); // same contract validation as memory driver
  await this.producer.send({
    topic: topicFor(parsed.type),            // per-type, or a single 'finnever.events'
    messages: [{
      key: parsed.key,                       // partition by listing/lead id => per-key ordering
      value: JSON.stringify(parsed),
      headers: { type: parsed.type, id: parsed.id }, // cheap filtering + tracing
    }],
    acks: -1,                                // wait for all in-sync replicas (durability)
  });
}
```

### 2. Wire the producer and consumers in `start()`

Construct one `Kafka` client from `env.eventBus.kafkaBrokers`, one shared producer, and **one consumer per logical consumer** (each with its own `groupId`). The consumer group is what makes fan-out work: two groups on the same topic each get a full copy of the stream; two members of the *same* group split the partitions (that's your horizontal scale + rebalancing story).

```ts
private kafka = new Kafka({ clientId: 'finnever-api', brokers: env.eventBus.kafkaBrokers });
private producer = this.kafka.producer({ idempotent: true }); // dedups producer retries
private handlers = new Map<string, EventHandler[]>();         // populated by subscribe()

subscribe(type: EventType | '*', handler: EventHandler): void {
  // Synchronous: just record intent. The real consumer connects in start().
  const list = this.handlers.get(type) ?? [];
  this.handlers.set(type, [...list, handler]);
}

async start(): Promise<void> {
  await this.producer.connect();
  const consumer = this.kafka.consumer({ groupId: 'finnever-api-fanout' });
  await consumer.connect();
  await consumer.subscribe({ topics: [/* the topics you use */], fromBeginning: false });
  await consumer.run({
    eachMessage: async ({ message }) => {
      const event = FinneverEvent.parse(JSON.parse(message.value!.toString()));
      if (await alreadyProcessed(event.id)) return;  // idempotency — see step 4
      await this.dispatch(event);                    // call type-specific + '*' handlers
      await markProcessed(event.id);
    },
  });
}
```

> Design choice: **one API-wide consumer group** (handlers dispatched in-process) is the simplest port and keeps `handlers.ts` untouched. The more scalable design is **one group per feature** (`analytics-ingest`, `lead-triage`, `saved-search-matcher`) so a slow triage consumer can't stall analytics and each can scale/replay independently. Mention both; ship the simple one, note the upgrade.

### 3. The outbox pattern — kill the dual write

The naive publisher does two writes with no shared transaction:

```ts
await pg.query('INSERT INTO leads …');   // write 1: domain state
await bus.publish(makeEvent('lead.captured', …)); // write 2: broker — crash here => lost event
```

If the process dies between them, Postgres and Kafka disagree forever. The fix: in **one Postgres transaction**, write the domain change **and** an `outbox` row. A separate **relay** reads unsent outbox rows and publishes them to Kafka, marking each sent. Now the only source of truth is Postgres; Kafka is eventually consistent with it, and a crash just means the relay retries (hence at-least-once, hence idempotent consumers).

```sql
-- infra/postgres: outbox table
CREATE TABLE outbox (
  id           uuid PRIMARY KEY,            -- reuse the FinneverEvent.id
  type         text        NOT NULL,        -- e.g. 'lead.captured'
  event_key    text        NOT NULL,        -- partition key (listing/lead id)
  payload      jsonb       NOT NULL,        -- the full validated envelope
  created_at   timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz                  -- NULL until the relay ships it
);
CREATE INDEX outbox_unpublished_idx ON outbox (created_at) WHERE published_at IS NULL;
```

```ts
// In the leads route, one atomic transaction — no broker call on the hot path:
await pg.query('BEGIN');
await pg.query('INSERT INTO leads (…) VALUES (…)');
await pg.query(
  'INSERT INTO outbox (id, type, event_key, payload) VALUES ($1,$2,$3,$4)',
  [ev.id, ev.type, ev.key, ev],
);
await pg.query('COMMIT');
```

```ts
// The relay loop — a small poller (or a Postgres LISTEN/NOTIFY trigger to avoid polling):
async function relayTick() {
  const { rows } = await pg.query(
    `SELECT * FROM outbox WHERE published_at IS NULL
       ORDER BY created_at
       FOR UPDATE SKIP LOCKED LIMIT 100`, // SKIP LOCKED => safe to run N relays
  );
  for (const r of rows) {
    await bus.publish(r.payload);         // KafkaEventBus.publish
    await pg.query('UPDATE outbox SET published_at = now() WHERE id = $1', [r.id]);
  }
}
```

`FOR UPDATE SKIP LOCKED` is the trick that lets you run multiple relay workers without double-publishing the same row. Ordering per key is preserved because rows for one `event_key` are inserted in commit order and published in `created_at` order.

### 4. Idempotent consumers (because delivery is at-least-once)

The relay can publish a row twice (crash after `publish`, before `UPDATE`). The broker can redeliver on rebalance. So **every consumer must be idempotent on `event.id`.** Two options:

- **Processed-ledger:** a `consumed_events(consumer_group, event_id)` table with a unique constraint; `INSERT … ON CONFLICT DO NOTHING` and skip if it was already there.
- **Natural idempotency:** make the side effect itself convergent (Feature 05's "already scored?" guard; ClickHouse `ReplacingMergeTree`/dedup by `event_id`; upserts keyed by id). Prefer this where you can — it needs no extra bookkeeping.

```ts
async function alreadyProcessed(id: string): Promise<boolean> {
  const { rowCount } = await pg.query(
    'INSERT INTO consumed_events (consumer_group, event_id) VALUES ($1,$2) ON CONFLICT DO NOTHING',
    ['finnever-api-fanout', id],
  );
  return rowCount === 0; // 0 => the row already existed => skip
}
```

### 5. Dead-letter topic + retry

A consumer that throws on a poison message must not block its partition forever. Retry a bounded number of times (kafkajs surfaces `message.headers` and you can track attempts), then route the message to a **dead-letter topic** (`finnever.events.dlq`) with the error attached, and commit the offset so the partition advances. Operationally you alert on DLQ depth and replay from it after a fix.

```ts
eachMessage: async ({ message, partition, topic }) => {
  try {
    await handle(message);
  } catch (err) {
    if (attempts(message) >= MAX_RETRIES) {
      await producer.send({ topic: `${topic}.dlq`, messages: [{
        key: message.key, value: message.value,
        headers: { ...message.headers, error: String(err), origin: topic },
      }]});
      return; // offset commits => partition keeps moving
    }
    throw err; // let kafkajs redeliver
  }
}
```

### 6. Consumer lag & replay

Lag = latest produced offset − a group's committed offset; it's your primary health metric (a growing lag means a consumer can't keep up). Inspect and replay by **committed offset**, which is per-group and durable in the broker — the whole reason a broker beats the in-memory bus:

```bash
# how far behind is each consumer group?
rpk group describe finnever-api-fanout          # shows LAG per partition
# replay a consumer from the start of retention:
rpk group seek finnever-api-fanout --to start
```

### 7. Map every concept to Azure Event Hubs

Event Hubs exposes a **Kafka endpoint**, so the driver code is unchanged — only connection config differs.

| Kafka / Redpanda concept | Azure Event Hubs equivalent |
| --- | --- |
| Broker / bootstrap server | Event Hubs **namespace** endpoint (`<ns>.servicebus.windows.net:9093`, TLS + SASL) |
| Topic | **Event Hub** |
| Partition (key→partition hash) | Partition (same partition-key ordering guarantee) |
| Consumer group | **Consumer group** (same term, same semantics) |
| Committed offset / retained log | Offset + **retention** (1–7+ days) |
| Dead-letter topic | A second Event Hub used as DLQ (no built-in DLQ on the Kafka surface) |
| `KAFKA_BROKERS` | Namespace FQDN; auth via SASL `$ConnectionString` |

Just point `KAFKA_BROKERS` at the namespace and add the SASL/TLS block to the `Kafka` client config — no logic changes.

### 8. Flip the switch

```bash
docker compose --profile events up -d          # start Redpanda on localhost:19092
# in the root .env:
#   EVENT_BUS_DRIVER=kafka
#   KAFKA_BROKERS=localhost:19092
pnpm --filter @finnever/api dev                 # API now boots the KafkaEventBus
```

---

## Acceptance criteria

1. **Broker is up:**
   ```bash
   docker compose --profile events up -d
   docker exec finnever-redpanda rpk cluster info   # brokers listed, healthy
   ```
2. **Routes still work end-to-end** with `EVENT_BUS_DRIVER=kafka`:
   ```bash
   curl -s -XPOST localhost:8787/events/view -H 'content-type: application/json' \
     -d '{"listingId":"<real-id>","sessionId":"s1","surface":"pdp"}' -o /dev/null -w '%{http_code}\n'
   # expect 202
   curl -s -XPOST localhost:8787/leads -H 'content-type: application/json' \
     -d '{"listingId":"<real-id>","name":"T","email":"t@x.com","intent":"buy","channel":"web"}'
   # expect {"id":"…","status":"…"}
   ```
3. **Messages are visible in Redpanda:**
   ```bash
   docker exec finnever-redpanda rpk topic consume finnever.lead.captured --num 1
   # prints a JSON FinneverEvent with key = the listing/lead id, type "lead.captured"
   ```
   The API's `bus.subscribe('*', …)` logger also prints `[event] lead.captured key=… v0`.
4. **Outbox drains:** every published event has a matching `outbox` row that becomes non-NULL:
   ```sql
   SELECT count(*) FROM outbox WHERE published_at IS NULL;  -- trends to 0 as the relay runs
   ```
5. **Kill/restart replays, no loss:** stop the API mid-stream, publish more views, restart. The consumer resumes from its committed offset and processes the backlog — total processed count equals total produced, with **no duplicates surfacing** (idempotency guard holds even though redelivery happens):
   ```bash
   rpk group describe finnever-api-fanout   # LAG returns to 0 after restart
   ```

---

## Stretch goals

- **One consumer group per feature** (`analytics-ingest`, `lead-triage`, `saved-search-matcher`) so they scale, lag, and replay independently — and a poison message in one can't stall the others.
- **LISTEN/NOTIFY relay** instead of polling: a Postgres trigger on `outbox` wakes the relay immediately, cutting publish latency to milliseconds.
- **Schema registry / versioning:** the envelope already carries `version` — enforce it and evolve payloads without breaking consumers.
- **DLQ replay tool:** a small script that reads `finnever.events.dlq`, re-validates, and re-publishes fixed messages.
- **Transactional producer:** use kafkajs transactions so a batch of outbox rows publishes atomically.
- **Exactly-once-ish read-process-write** using Kafka's transactional API, and be ready to explain why it's still bounded by your side-effect's idempotency.

---

## Interview talking points

- **Outbox beats dual-write.** Writing Postgres then publishing to Kafka is two writes with no shared transaction — crash in the gap and they diverge forever. The outbox makes Postgres the single source of truth and lets a relay ship events at-least-once; naming this pattern unprompted is the signal.
- **Exactly-once is a myth; idempotency is the tool.** Real brokers deliver at-least-once, relays and rebalances redeliver — so consumers converge on `event.id` (dedupe ledger or naturally idempotent upserts) instead of chasing an impossible guarantee.
- **Partition key = ordering unit.** Keying by listing id puts all of a listing's events on one partition, so `price_changed` before `status_changed` is preserved without a global lock — and only within that key.
- **Consumer groups are both fan-out and scale.** One group per feature gives each a full copy of the stream; adding members to a group splits partitions and rebalances. Lag (produced − committed offset) is the health metric you alert on.
- **In-process is the right default until it isn't.** The `MemoryEventBus` is perfect for dev and single-process reasoning; you reach for a broker exactly when you need durability, cross-replica fan-out, replay, or back-pressure — and this repo makes that a one-line `EVENT_BUS_DRIVER` flip.
- **Same code, Redpanda to Event Hubs.** Both speak the Kafka protocol, so `kafkajs` runs unchanged; only brokers + SASL/TLS config differ. That portability is why you target the Kafka surface rather than a proprietary SDK.
