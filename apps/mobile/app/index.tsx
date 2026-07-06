import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useRouter } from 'expo-router';
import type { Lead } from '@finnever/types';

/**
 * Agent lead inbox — the working slice of the mobile app.
 *
 * It reads GET /leads (the same endpoint that backs the web dashboard) and
 * renders the revenue objects as a pull-to-refresh list. Tapping a row opens
 * the detail screen.
 *
 * Feature 09 (docs/features/09-*.md) will:
 *   - register an Expo push token (expo-notifications) and fire a push when a
 *     `lead.scored` event lands, so agents get a buzz on hot leads;
 *   - scope this list to the signed-in agent via `?agentId=` once agent auth
 *     exists (today it shows the 100 most-recent leads across the marketplace).
 */

// Prefer the Expo public env var; fall back to the local API for dev.
const API_BASE = process.env.EXPO_PUBLIC_API_URL ?? 'http://localhost:8787';

// Finnever palette.
const INK = '#14110f';
const PAPER = '#f6f3ee';
const CARD = '#ffffff';
const LINE = '#e4ddd2';
const TERRACOTTA = '#b4553b';
const MUTED = '#6b625a';

/**
 * GET /leads returns raw Postgres rows (snake_case columns), not the camelCase
 * `Lead` schema. We type the wire shape explicitly and map it to `Lead` so the
 * rest of the UI works against the shared domain type.
 */
type LeadRow = {
  id: string;
  listing_id: string;
  assigned_agent_id: string | null;
  name: string;
  email: string;
  phone: string | null;
  message: string | null;
  intent: Lead['intent'];
  channel: Lead['channel'];
  status: Lead['status'];
  score: number | null;
  score_reason: string | null;
  created_at: string;
};

function toLead(row: LeadRow): Lead {
  return {
    id: row.id,
    listingId: row.listing_id,
    assignedAgentId: row.assigned_agent_id,
    name: row.name,
    email: row.email,
    phone: row.phone,
    message: row.message,
    intent: row.intent,
    channel: row.channel,
    status: row.status,
    score: row.score,
    scoreReason: row.score_reason,
    createdAt: row.created_at,
  };
}

/** Compact relative time, e.g. "3h", "2d", "just now". */
function relativeTime(iso: string): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return '';
  const secs = Math.max(0, Math.floor((Date.now() - then) / 1000));
  if (secs < 60) return 'just now';
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d`;
  return `${Math.floor(days / 7)}w`;
}

export default function LeadInbox() {
  const router = useRouter();
  const [leads, setLeads] = useState<Lead[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await fetch(`${API_BASE}/leads`);
      if (!res.ok) throw new Error(`Request failed (${res.status})`);
      const json: { results: LeadRow[] } = await res.json();
      setLeads(json.results.map(toLead));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong');
    }
  }, []);

  useEffect(() => {
    // Initial fetch on mount.
    load().finally(() => setLoading(false));
  }, [load]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }, [load]);

  if (loading) {
    return (
      <View style={styles.centered}>
        <ActivityIndicator color={TERRACOTTA} />
        <Text style={styles.centeredNote}>Loading leads…</Text>
      </View>
    );
  }

  if (error) {
    return (
      <View style={styles.centered}>
        <Text style={styles.errorTitle}>Couldn’t load leads</Text>
        <Text style={styles.centeredNote}>{error}</Text>
        <Pressable style={styles.retry} onPress={() => { setLoading(true); load().finally(() => setLoading(false)); }}>
          <Text style={styles.retryText}>Retry</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <FlatList
      data={leads}
      keyExtractor={(l) => l.id}
      contentContainerStyle={leads.length === 0 ? styles.emptyContainer : styles.listContainer}
      refreshControl={
        <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={TERRACOTTA} />
      }
      ListEmptyComponent={
        <View style={styles.centered}>
          <Text style={styles.emptyTitle}>No leads yet</Text>
          <Text style={styles.centeredNote}>New inquiries will appear here.</Text>
        </View>
      }
      renderItem={({ item }) => <LeadItem lead={item} onPress={() => router.push(`/lead/${item.id}`)} />}
    />
  );
}

function LeadItem({ lead, onPress }: { lead: Lead; onPress: () => void }) {
  return (
    <Pressable style={styles.row} onPress={onPress}>
      <View style={styles.rowHeader}>
        <Text style={styles.name} numberOfLines={1}>
          {lead.name}
        </Text>
        <Text style={styles.time}>{relativeTime(lead.createdAt)}</Text>
      </View>
      <View style={styles.badges}>
        <IntentBadge intent={lead.intent} />
        <Text style={styles.status}>{lead.status}</Text>
      </View>
      <Text style={styles.listingId}>Listing #{lead.listingId.slice(0, 8)}</Text>
    </Pressable>
  );
}

function IntentBadge({ intent }: { intent: Lead['intent'] }) {
  return (
    <View style={styles.badge}>
      <Text style={styles.badgeText}>{intent}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
    backgroundColor: PAPER,
  },
  centeredNote: { marginTop: 8, color: MUTED, fontSize: 14 },
  errorTitle: { color: INK, fontSize: 18, fontWeight: '600' },
  emptyTitle: { color: INK, fontSize: 18, fontWeight: '600' },
  retry: {
    marginTop: 16,
    backgroundColor: TERRACOTTA,
    paddingHorizontal: 20,
    paddingVertical: 10,
    borderRadius: 8,
  },
  retryText: { color: PAPER, fontWeight: '600' },
  listContainer: { padding: 16, gap: 12 },
  emptyContainer: { flexGrow: 1 },
  row: {
    backgroundColor: CARD,
    borderColor: LINE,
    borderWidth: 1,
    borderRadius: 12,
    padding: 16,
    gap: 8,
  },
  rowHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 12 },
  name: { flex: 1, color: INK, fontSize: 17, fontWeight: '600' },
  time: { color: MUTED, fontSize: 13 },
  badges: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  badge: {
    backgroundColor: TERRACOTTA,
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 999,
  },
  badgeText: { color: PAPER, fontSize: 12, fontWeight: '600', textTransform: 'capitalize' },
  status: { color: MUTED, fontSize: 13, textTransform: 'capitalize' },
  listingId: { color: MUTED, fontSize: 13 },
});
