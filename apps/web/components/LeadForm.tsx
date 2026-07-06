'use client';

import { useState } from 'react';

const API = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:8787';

/** Contact-agent form. POSTs to /leads, which publishes `lead.captured`. */
export function LeadForm({ listingId }: { listingId: string }) {
  const [state, setState] = useState<'idle' | 'sending' | 'done' | 'error'>('idle');

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setState('sending');
    const form = new FormData(e.currentTarget);
    try {
      const res = await fetch(`${API}/leads`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          listingId,
          name: form.get('name'),
          email: form.get('email'),
          phone: form.get('phone') || undefined,
          message: form.get('message') || undefined,
          intent: form.get('intent'),
          channel: 'web',
        }),
      });
      setState(res.ok ? 'done' : 'error');
    } catch {
      setState('error');
    }
  }

  if (state === 'done') {
    return <p className="ok">Thanks — an agent will reach out shortly.</p>;
  }

  return (
    <form onSubmit={onSubmit}>
      <select name="intent" defaultValue="tour">
        <option value="tour">Request a tour</option>
        <option value="question">Ask a question</option>
        <option value="offer">Make an offer</option>
      </select>
      <input name="name" placeholder="Your name" required />
      <input name="email" type="email" placeholder="Email" required />
      <input name="phone" placeholder="Phone (optional)" />
      <textarea name="message" placeholder="Message" rows={3} />
      <button className="btn" type="submit" disabled={state === 'sending'}>
        {state === 'sending' ? 'Sending…' : 'Contact agent'}
      </button>
      {state === 'error' && <p className="err">Something went wrong — is the API running?</p>}
    </form>
  );
}
