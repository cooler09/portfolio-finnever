import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';

/**
 * Root layout for the Finnever agent app.
 *
 * React Native shares the React model with the Next.js public portal in
 * apps/web — same components, hooks, and mental model — so an agent-facing
 * native surface reuses the team's existing React fluency. That shared runtime
 * is the payoff of choosing React for the flagship: one paradigm, two shells.
 *
 * Feature 09 (docs/features/09-*.md) layers push notifications, agent auth,
 * and richer screens on top of this shell.
 */

// Finnever palette (mirrors apps/web).
const INK = '#14110f';
const PAPER = '#f6f3ee';

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      {/* Light-on-dark status bar to sit atop the ink header. */}
      <StatusBar style="light" />
      <Stack
        screenOptions={{
          headerStyle: { backgroundColor: INK },
          headerTintColor: PAPER,
          headerTitleStyle: { color: PAPER, fontWeight: '600' },
          contentStyle: { backgroundColor: PAPER },
        }}
      >
        <Stack.Screen name="index" options={{ title: 'Leads' }} />
        <Stack.Screen name="lead/[id]" options={{ title: 'Lead' }} />
      </Stack>
    </SafeAreaProvider>
  );
}
