import { StyleSheet, Text, View } from 'react-native';
import { Stack, useLocalSearchParams } from 'expo-router';

/**
 * Lead detail — intentionally minimal for now.
 *
 * Feature 09 (docs/features/09-*.md) fleshes this out:
 *   - fetch GET /leads/:id and show name / email / phone / message / score;
 *   - status updates (new → contacted → qualified → closed/lost) via a
 *     PATCH /leads/:id endpoint, gated behind agent auth;
 *   - deep-linking from a push notification straight to this screen.
 */

const INK = '#14110f';
const PAPER = '#f6f3ee';
const MUTED = '#6b625a';

export default function LeadDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();

  return (
    <View style={styles.container}>
      <Stack.Screen options={{ title: 'Lead' }} />
      <Text style={styles.label}>Lead ID</Text>
      <Text style={styles.id}>{id}</Text>
      <Text style={styles.note}>
        Full lead detail and status updates ship with Feature 09.
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: PAPER, padding: 24, gap: 8 },
  label: { color: MUTED, fontSize: 13, textTransform: 'uppercase', letterSpacing: 1 },
  id: { color: INK, fontSize: 18, fontWeight: '600' },
  note: { marginTop: 16, color: MUTED, fontSize: 15, lineHeight: 22 },
});
