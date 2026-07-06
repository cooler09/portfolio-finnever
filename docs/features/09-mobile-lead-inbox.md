# Feature 09 — Mobile Lead Inbox + Push (Expo)

**Goal:** Extend the runnable Expo lead inbox into a real agent tool — a lead detail screen, in-app status updates that persist, and a push notification the moment a lead is scored/assigned.
**Difficulty:** Core
**Primary skill:** React Native / Expo + push notifications (device token registry → Expo push service).

---

## Why this matters

Speed-to-lead is won or lost on the agent's phone, not their desk. The web dashboard (Feature 03) is where an agent triages at their laptop; the mobile app is where they get buzzed while showing an apartment and tap straight into a hot lead. A media-and-technology company that sells real estate — Finnever's whole premise, and Serhant/S.MPLE's in the real world — lives or dies on how fast a licensed agent reacts to `lead.scored`. This feature closes that loop: the AI triage of Feature 05 fans a `lead.scored` event onto the bus, and a phone lights up seconds later.

The interview angle is **shared-stack leverage**. The flagship web app is React/Next, the dashboard is Svelte, and mobile is React Native — but React Native reuses the same mental model, the same `@finnever/types` domain package, and often the same fetch/hook patterns as the web team. That is a deliberate hiring decision: a small proptech team gets more done when a web engineer can ship a mobile fix than when mobile is a walled-off native (Swift/Kotlin) or Flutter/Dart codebase. Being able to defend "React Native because skill and code reuse dominate for a team this size" is exactly the tradeoff conversation these interviews probe.

The second axis is **push architecture**: permissions → device token registry → a push service (Expo) → deep link back into the app. It's a small, complete distributed-notification system, and it's a great thing to whiteboard.

---

## Where in the code

- **`apps/mobile/app/index.tsx`** — *works today.* The inbox reads `GET /leads`, maps the snake_case Postgres rows to the shared `Lead` type, and renders a pull-to-refresh `FlatList`. Tapping a row does `router.push('/lead/${id}')`. Leave the list logic; you'll add push registration on mount.
- **`apps/mobile/app/lead/[id].tsx`** — *minimal stub.* Today it just echoes the `id` from `useLocalSearchParams` and a "ships with Feature 09" note. This is the screen you flesh out.
- **`apps/mobile/app.json`** — Expo config (`scheme: "finnever"` already set for deep links, `newArchEnabled`). You'll add the `expo-notifications` plugin here.
- **`apps/mobile/package.json`** — add `expo-notifications` and `expo-device` to `dependencies` (a separate process installs — do not run the installer yourself).
- **`apps/api/src/routes/leads.ts`** — *has `POST /` and `GET /` only.* You'll add **`GET /leads/:id`** and **`PATCH /leads/:id`** here. It already imports `query`, `bus`, `makeEvent`, `badRequest`.
- **`apps/api/src/events/handlers.ts`** — the `lead.scored` fan-out is where the API sends the Expo push. Note Feature 05 *publishes* `lead.scored`; this feature *consumes* it for notifications. (Feature 05 must be running for a real score to fire.)
- **`infra/postgres/01_schema.sql`** — the `leads` table has `status lead_status NOT NULL DEFAULT 'new'` (`lead_status` = `new | contacted | qualified | closed | lost`). The `agents` table has **no push-token column yet** — you'll add a device registry (see below).
- **`packages/types`** — `LeadStatus` enum and the `Lead` type are already exported; the `lead.scored` event data is `{ leadId, score, reason, assignedAgentId }`.
- **ENV:** `EXPO_PUBLIC_API_URL` (defaults to `http://localhost:8787`). Critical caveat below for physical devices.

---

## Build it

### 1. API — `GET /leads/:id`

The detail screen needs a single lead. Add a handler next to the existing ones in `apps/api/src/routes/leads.ts`. Return the same column set the list uses so the client can reuse its `toLead` mapper; 404 when missing.

```ts
leads.get('/:id', async (c) => {
  const rows = await query(
    `SELECT id, listing_id, assigned_agent_id, name, email, phone, message,
            intent, channel, status, score, score_reason, created_at
       FROM leads WHERE id = $1`,
    [c.req.param('id')],
  );
  const row = rows.rows[0];
  if (!row) return notFound(c, 'lead not found'); // import notFound from ../lib/http.js
  return c.json(row);
});
```

### 2. API — `PATCH /leads/:id` for status

Validate the body against the shared enum so the wire contract and DB `lead_status` type can't drift. Keep it narrow — a status control, not a general row editor.

```ts
const UpdateLead = z.object({ status: LeadStatus }); // import LeadStatus from @finnever/types

leads.patch('/:id', async (c) => {
  const parsed = UpdateLead.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return badRequest(c, 'invalid status', parsed.error.flatten());
  const rows = await query(
    `UPDATE leads SET status = $1 WHERE id = $2
     RETURNING id, status`,
    [parsed.data.status, c.req.param('id')],
  );
  if (!rows.rows[0]) return notFound(c, 'lead not found');
  return c.json(rows.rows[0]);
});
```

> Design note: a status change is a domain event too. Optional but tidy — publish `lead.status_changed` here so analytics (Feature 02) can build a funnel. Stay minimal if you're short on time.

### 3. Mobile — the detail screen

Rewrite `app/lead/[id].tsx` to fetch `GET /leads/:id`, show name/email/phone/message/intent/score/reason, and render a status control. Reuse the palette and the `LeadRow → Lead` mapper shape from `index.tsx` (factor it into a shared module if you want DRY across screens).

```tsx
const { id } = useLocalSearchParams<{ id: string }>();
const [lead, setLead] = useState<Lead | null>(null);

useEffect(() => {
  fetch(`${API_BASE}/leads/${id}`)
    .then((r) => r.json())
    .then((row) => setLead(toLead(row)));
}, [id]);
```

The status control is just the enum rendered as tappable chips; on tap, optimistically update local state, then `PATCH` and reconcile on failure:

```tsx
async function setStatus(next: Lead['status']) {
  const prev = lead;
  setLead((l) => (l ? { ...l, status: next } : l)); // optimistic
  const res = await fetch(`${API_BASE}/leads/${id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ status: next }),
  });
  if (!res.ok) setLead(prev); // roll back on error
}
```

Enable the tab bar / deep-link title via `<Stack.Screen options={{ title: lead?.name ?? 'Lead' }} />`.

### 4. Mobile — register the Expo push token

Add `expo-notifications` + `expo-device` and, on inbox mount, request permission and register the token. Guard on a real device (simulators/emulators can't get remote push tokens — iOS simulator has no APNs).

```tsx
import * as Notifications from 'expo-notifications';
import * as Device from 'expo-device';

async function registerForPush(agentId: string) {
  if (!Device.isDevice) return; // no remote push on simulators
  const { status } = await Notifications.requestPermissionsAsync();
  if (status !== 'granted') return;
  const projectId = /* Constants.expoConfig?.extra?.eas?.projectId */ undefined;
  const token = (await Notifications.getExpoPushTokenAsync({ projectId })).data;
  // ExponentPushToken[xxxxxxxx] — hand it to the API to store against this agent
  await fetch(`${API_BASE}/agents/${agentId}/push-token`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token }),
  });
}
```

Add the plugin to `app.json` so the native module is configured:

```json
"plugins": ["expo-router", "expo-notifications"]
```

Set a foreground handler (so a push shows while the app is open) and a response listener that deep-links to the lead:

```tsx
Notifications.setNotificationHandler({
  handleNotification: async () => ({ shouldShowBanner: true, shouldPlaySound: true }),
});
Notifications.addNotificationResponseReceivedListener((r) => {
  const leadId = r.notification.request.content.data?.leadId;
  if (leadId) router.push(`/lead/${leadId}`);
});
```

### 5. API — a device token registry

A push service needs somewhere to look up "which device(s) belong to the agent this lead was assigned to." Add a column or a small table. Simplest: a nullable `expo_push_token TEXT` on `agents` (a real app uses a one-to-many `agent_devices` table — an agent has a phone and a tablet, and tokens rotate). Add the `POST /agents/:id/push-token` route to persist it:

```sql
-- infra/postgres/01_schema.sql (or a migration)
ALTER TABLE agents ADD COLUMN IF NOT EXISTS expo_push_token TEXT;
```

### 6. API — send the push from the `lead.scored` consumer

In `apps/api/src/events/handlers.ts`, subscribe to `lead.scored`, look up the assigned agent's token, and POST to Expo's push service. Narrow the union first (the handler receives any `FinneverEvent`), and never let a push failure crash the consumer — the bus already isolates throws, but degrade cleanly.

```ts
bus.subscribe('lead.scored', async (e) => {
  if (e.type !== 'lead.scored') return;         // narrow the discriminated union
  if (!e.data.assignedAgentId) return;
  const { rows } = await query<{ expo_push_token: string | null }>(
    `SELECT expo_push_token FROM agents WHERE id = $1`, [e.data.assignedAgentId],
  );
  const token = rows[0]?.expo_push_token;
  if (!token) return;                            // no device registered — nothing to do

  await fetch('https://exp.host/--/api/v2/push/send', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      to: token,
      title: `New lead · score ${e.data.score}`,
      body: e.data.reason,
      data: { leadId: e.data.leadId },           // drives the deep link in step 4
      sound: 'default',
    }),
  });
});
```

> Expo's push service brokers to APNs (iOS) and FCM (Android) so you POST one JSON shape instead of integrating both vendor protocols. In production you'd batch (up to 100 messages per request), read the ticket/receipt responses, and evict tokens that come back `DeviceNotRegistered`.

---

## Acceptance criteria

1. **API endpoints exist.** With a real seeded lead id:
   ```bash
   curl -s localhost:8787/leads/<LID> | jq '{id, name, status, score}'
   curl -s -XPATCH localhost:8787/leads/<LID> \
     -H 'content-type: application/json' -d '{"status":"contacted"}'
   # => {"id":"<LID>","status":"contacted"}
   ```
   A re-fetch shows the new status; an invalid status returns HTTP 400.
2. **Inbox → detail.** `pnpm --filter @finnever/mobile start` (or `expo start`); the inbox lists seeded leads; tapping one opens the detail screen showing name/email/message/score.
3. **Status persists.** Change the status on the detail screen, kill and reopen the app — the change survives (it's in Postgres, verifiable with the `curl` above).
4. **Push round-trip.** With Feature 05 running, POST a new lead; when it's scored the assigned agent's device receives a push titled `New lead · score NN`. Tapping it deep-links to `/lead/<id>`.
   ```bash
   curl -s localhost:8787/leads/<LID> | jq -r .assigned_agent_id   # confirm assignee
   # observability logger should also print: [event] lead.scored key=<LID> v0
   ```
5. **Token is stored.** After launching on a physical device, `SELECT expo_push_token FROM agents WHERE id = '<agent>'` returns a non-NULL `ExponentPushToken[...]`.

---

## Stretch goals

- **`agent_devices` table** (one-to-many) with `last_seen_at`, so an agent can have a phone + tablet and stale tokens get pruned on `DeviceNotRegistered` receipts.
- **Read the Expo receipts:** the initial response is a *ticket*; poll `getPushNotificationReceiptsAsync` to confirm delivery and evict dead tokens.
- **Badge count** the app icon with the number of un-actioned hot leads via `Notifications.setBadgeCountAsync`.
- **Publish `lead.status_changed`** from the PATCH and light up a funnel in ClickHouse (Feature 02).
- **EAS Update / OTA:** wire `expo-updates` so a JS-only fix (a copy tweak, a bug in the status control) ships over-the-air without an App Store review cycle.
- **Agent auth + scoping:** replace the "100 most-recent leads" list with `?agentId=` bound to the signed-in agent.

---

## Interview talking points

- **React Native is a team decision about code and skill reuse.** The same React model, the same `@finnever/types` contracts, and often the same hooks/fetch patterns move between web and mobile — a web engineer can ship a mobile fix. That leverage is why the flagship is React (not Svelte or Dart/Flutter or dual native Swift/Kotlin) for a small proptech team; you trade a sliver of native polish for velocity.
- **Expo managed workflow + EAS Update (OTA).** You ship JS/asset changes over-the-air and skip the multi-day App Store review for anything that isn't a native-module change — decisive when a status-update bug is costing agents leads today. Know the line: native changes still need a store build.
- **Push is a small distributed system.** Permissions → device token registry (tokens rotate, one agent → many devices) → a broker (Expo → APNs/FCM) → tickets/receipts → deep link. Expo's service is the reason you POST one JSON shape instead of integrating two vendor protocols; the tradeoff is a dependency in the delivery path.
- **The notification is event-driven, not request/response.** The push is a *consumer* of `lead.scored` (Feature 05 is the producer). The lead-capture handler never waits on or knows about the phone — add SMS or email later as more consumers, zero changes upstream.
- **LAN networking bites everyone once.** `EXPO_PUBLIC_API_URL` defaults to `localhost`, which on a physical device means *the phone itself*, not your Mac. Set it to your machine's LAN IP (e.g. `http://192.168.1.20:8787`) so the device can reach the API; `localhost` only works in the simulator.
- **Optimistic UI with rollback** keeps the status control feeling instant on a flaky cellular connection while staying correct when the PATCH fails.
```
