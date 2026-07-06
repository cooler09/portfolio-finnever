import Anthropic from '@anthropic-ai/sdk';
import { env, hasAnthropicKey } from '../env.js';

/**
 * Anthropic client for the S.MPLE-style AI features (04, 05, 06).
 *
 * Model guidance (see docs/features and the /claude-api reference):
 *   - MODELS.assistant  — the "AI chief of staff". Most capable; use adaptive
 *                         thinking + effort for reasoning-heavy tool use.
 *   - MODELS.fast       — cheap, high-volume classification (lead triage).
 *
 * Reasoning parameters for Opus 4.8 / Haiku:
 *   thinking: { type: 'adaptive' }            // Opus 4.8 / 4.7 / Sonnet 5
 *   output_config: { effort: 'high' }         // low | medium | high | xhigh | max
 * Structured output: use `output_config.format` (json_schema) — NOT assistant
 * prefill (prefill 400s on current models).
 */
export const MODELS = {
  assistant: 'claude-opus-4-8',
  fast: 'claude-haiku-4-5',
} as const;

let client: Anthropic | null = null;

export function getAnthropic(): Anthropic {
  if (!hasAnthropicKey) {
    throw new Error(
      'ANTHROPIC_API_KEY is not set. Add it to .env to use the AI features ' +
        '(04 description generator, 05 lead triage, 06 assistant).',
    );
  }
  client ??= new Anthropic({ apiKey: env.anthropicApiKey });
  return client;
}

export { hasAnthropicKey };
