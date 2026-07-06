<script lang="ts">
  import type { Lead } from '@finnever/types';
  import type { PageData } from './$types';

  let { data }: { data: PageData } = $props();

  // Metric cards. Only `Leads` has a real value today (from the inbox payload);
  // views / conversion / avg-DOM come from ClickHouse rollups (Feature 02/03),
  // so they render as marked placeholders until `data.summary` is non-null.
  interface Metric {
    label: string;
    value: string | null; // null → render as a marked placeholder
    real: boolean; // true → a real value already available client-side
  }

  const metrics = $derived<Metric[]>([
    {
      label: 'Total views',
      value: data.summary ? formatInt(data.summary.totalViews) : null,
      real: false,
    },
    {
      label: 'Leads',
      value: data.summary ? formatInt(data.summary.leads) : formatInt(data.leads.length),
      real: !data.summary,
    },
    {
      label: 'Conversion',
      value: data.summary ? `${(data.summary.conversion * 100).toFixed(1)}%` : null,
      real: false,
    },
    {
      label: 'Avg days-on-market',
      value: data.summary ? String(data.summary.avgDaysOnMarket) : null,
      real: false,
    },
  ]);

  function formatInt(n: number): string {
    return new Intl.NumberFormat('en-US').format(n);
  }

  /** Short display id, e.g. "a1b2c3d4". */
  function shortId(id: string): string {
    return id.slice(0, 8);
  }

  function formatWhen(iso: string): string {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  }

  function scoreDisplay(lead: Lead): string {
    return lead.score === null ? '—' : String(lead.score);
  }
</script>

<section class="page-head">
  <h1>Lead inbox</h1>
  <p>
    Every inquiry across web, mobile, and partner channels, newest first. Triage,
    respond, and track conversion for your portfolio.
  </p>
</section>

<!-- Metric row: one working count, the rest awaiting the analytics service. -->
<div class="metrics">
  {#each metrics as m (m.label)}
    <div class="metric" class:placeholder={m.value === null}>
      <div class="label">{m.label}</div>
      <div class="value">{m.value ?? '—'}</div>
      {#if m.value === null}
        <div class="todo">Implement Feature 02 + 03</div>
      {:else if m.real}
        <div class="todo">live from inbox · analytics pending</div>
      {/if}
    </div>
  {/each}
</div>

<div class="callout">
  <span class="dot"></span>
  <div>
    Metrics above are wired to <code>GET /analytics/*</code>, which returns 501 until
    the ClickHouse rollups land. Build them next — see
    <code>docs/features/03-svelte-agent-dashboard.md</code> (and
    <code>docs/features/02-clickhouse-ingestion.md</code>).
  </div>
</div>

<div class="section-head">
  <h2>Recent leads</h2>
  <span class="count">{data.leads.length} shown</span>
</div>

{#if !data.apiReachable}
  <div class="empty">
    <h3>Can't reach the API</h3>
    <p>
      Start the Finnever API on <code>:8787</code> and seed the database, then reload.
    </p>
    <p class="note">
      <code>pnpm --filter @finnever/api dev</code> ·
      <code>pnpm --filter @finnever/api seed</code>
    </p>
  </div>
{:else if data.leads.length === 0}
  <div class="empty">
    <h3>No leads yet</h3>
    <p>New inquiries from the public portal and mobile app will appear here.</p>
  </div>
{:else}
  <div class="table-wrap">
    <table>
      <thead>
        <tr>
          <th>Lead</th>
          <th>Intent</th>
          <th>Listing</th>
          <th>Channel</th>
          <th>Status</th>
          <th>Score</th>
          <th>Received</th>
        </tr>
      </thead>
      <tbody>
        {#each data.leads as lead (lead.id)}
          <tr>
            <td>
              <div class="name">{lead.name}</div>
              <div class="sub">{lead.email}</div>
            </td>
            <td><span class="pill intent-{lead.intent}">{lead.intent}</span></td>
            <td><span class="mono">{shortId(lead.listingId)}</span></td>
            <td>{lead.channel}</td>
            <td><span class="pill status-{lead.status}">{lead.status}</span></td>
            <td>
              <span class="score" class:dash={lead.score === null}>{scoreDisplay(lead)}</span>
            </td>
            <td class="sub">{formatWhen(lead.createdAt)}</td>
          </tr>
        {/each}
      </tbody>
    </table>
  </div>
{/if}
