import type { Context } from 'hono';

/**
 * Standard 501 for a feature you haven't built yet. Every TODO route returns
 * this with a pointer to its guide, so the app boots and the surface is
 * discoverable before it's implemented.
 */
export function notImplemented(c: Context, feature: string, doc: string) {
  return c.json(
    {
      error: 'not_implemented',
      feature,
      todo: `Implement this — see ${doc}`,
    },
    501,
  );
}

export function badRequest(c: Context, message: string, details?: unknown) {
  return c.json({ error: 'bad_request', message, details }, 400);
}

export function notFound(c: Context, message = 'not found') {
  return c.json({ error: 'not_found', message }, 404);
}
