'use client';

import { useEffect } from 'react';

const API = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:8787';

/**
 * Fires a `listing.viewed` event when a detail page mounts. On the memory bus
 * this hits the logging consumer; once Feature 02 is built it lands in
 * ClickHouse and shows up on the agent dashboard.
 */
export function ViewTracker({ listingId }: { listingId: string }) {
  useEffect(() => {
    let sessionId = sessionStorage.getItem('fv_sid');
    if (!sessionId) {
      sessionId = crypto.randomUUID();
      sessionStorage.setItem('fv_sid', sessionId);
    }
    void fetch(`${API}/events/view`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      keepalive: true,
      body: JSON.stringify({
        listingId,
        sessionId,
        surface: 'web',
        referrer: document.referrer || null,
      }),
    }).catch(() => {});
  }, [listingId]);

  return null;
}
