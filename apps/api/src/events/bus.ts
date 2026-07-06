import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { FinneverEvent, type EventType } from '@finnever/types';
import { env } from '../env.js';

/**
 * Event bus abstraction.
 *
 * The API publishes domain events; consumers fan out (analytics ingest, lead
 * scoring, notifications, saved-search matching). Two drivers:
 *
 *   - `memory` (default): in-process EventEmitter. Zero infra, great for dev and
 *     for reasoning about the fan-out shape.
 *   - `kafka`  (Feature 07): Redpanda locally / Azure Event Hubs in prod.
 *     Intentionally left as a TODO — see docs/features/07-event-driven-fanout.md.
 *
 * Publishing validates against the FinneverEvent contract so a malformed event
 * can never reach a consumer.
 */

export type EventHandler = (event: FinneverEvent) => void | Promise<void>;

export interface EventBus {
  publish(event: FinneverEvent): Promise<void>;
  subscribe(type: EventType | '*', handler: EventHandler): void;
  start(): Promise<void>;
  stop(): Promise<void>;
}

/** Convenience: build a valid envelope around event data. */
export function makeEvent<E extends FinneverEvent>(
  type: E['type'],
  key: string,
  data: E['data'],
  version = 0,
): FinneverEvent {
  return FinneverEvent.parse({
    id: randomUUID(),
    type,
    key,
    occurredAt: new Date().toISOString(),
    version,
    data,
  });
}

// --- In-memory driver -------------------------------------------------------

class MemoryEventBus implements EventBus {
  private emitter = new EventEmitter();

  constructor() {
    this.emitter.setMaxListeners(100);
  }

  async publish(event: FinneverEvent): Promise<void> {
    const parsed = FinneverEvent.parse(event); // validate on publish
    this.emitter.emit(parsed.type, parsed);
    this.emitter.emit('*', parsed);
  }

  subscribe(type: EventType | '*', handler: EventHandler): void {
    this.emitter.on(type, (event: FinneverEvent) => {
      // Consumers must never take down the publisher — isolate failures.
      Promise.resolve(handler(event)).catch((err) => {
        console.error(`[bus] handler for "${type}" failed:`, err);
      });
    });
  }

  async start(): Promise<void> {}
  async stop(): Promise<void> {
    this.emitter.removeAllListeners();
  }
}

// --- Kafka driver (Feature 07 TODO) -----------------------------------------

class KafkaEventBus implements EventBus {
  async publish(): Promise<void> {
    throw new Error(
      'Kafka event bus not implemented — see docs/features/07-event-driven-fanout.md',
    );
  }
  subscribe(): void {
    throw new Error(
      'Kafka event bus not implemented — see docs/features/07-event-driven-fanout.md',
    );
  }
  async start(): Promise<void> {}
  async stop(): Promise<void> {}
}

export const bus: EventBus =
  env.eventBus.driver === 'kafka' ? new KafkaEventBus() : new MemoryEventBus();
