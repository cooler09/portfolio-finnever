import { Hono } from 'hono';
import { notImplemented } from '../lib/http.js';
import { hasAnthropicKey } from '../lib/anthropic.js';

/**
 * Features 04 & 06 — S.MPLE-style AI (Claude).
 *
 *   POST /ai/listings/:id/description   Feature 04 — generate listing marketing
 *                                       copy from structured fields, with
 *                                       fair-housing guardrails + structured output.
 *   POST /ai/assistant                  Feature 06 — the "AI chief of staff":
 *                                       natural-language questions answered with
 *                                       tool-calling over listings + leads.
 *
 * See docs/features/04-ai-listing-description.md and
 *     docs/features/06-ai-assistant.md. Use `getAnthropic()` + MODELS from
 *     ../lib/anthropic.ts.
 */
export const ai = new Hono();

ai.get('/health', (c) => c.json({ anthropicConfigured: hasAnthropicKey }));

ai.post('/listings/:id/description', (c) =>
  notImplemented(c, 'AI listing description (Feature 04)', 'docs/features/04-ai-listing-description.md'),
);

ai.post('/assistant', (c) =>
  notImplemented(c, 'AI chief-of-staff assistant (Feature 06)', 'docs/features/06-ai-assistant.md'),
);
