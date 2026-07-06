import { Hono } from 'hono';
import { notImplemented } from '../lib/http.js';

/**
 * Feature 08 — Saved searches + notifications.
 *
 * A saved search is a *standing query*: persist SavedSearchCriteria, then
 * re-evaluate every new listing against every saved search and notify matching
 * users (a fan-out / matching problem driven by the `listing.created` event).
 *
 * See docs/features/08-saved-search-notifications.md.
 */
export const savedSearches = new Hono();

const DOC = 'docs/features/08-saved-search-notifications.md';

savedSearches.post('/', (c) => notImplemented(c, 'create saved search (Feature 08)', DOC));
savedSearches.get('/', (c) => notImplemented(c, 'list saved searches (Feature 08)', DOC));
savedSearches.delete('/:id', (c) => notImplemented(c, 'delete saved search (Feature 08)', DOC));
