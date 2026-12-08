import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import { Redirect, Tabs } from 'expo-router';
import type { ComponentProps } from 'react';
import type { ColorValue } from 'react-native';

import { useConversations } from '@/api/conversations';
import { useSessionStore } from '@/auth/sessionStore';
import { useUnreadSync } from '@/chat/receipts';
import { BlockedScreen } from '@/components/BlockedScreen';
import { NotificationBell } from '@/notifications/NotificationBell';
import { ErrorScreen, LoadingScreen } from '@/components/StatusScreens';
import { useOnboardingState } from '@/onboarding/useOnboardingState';
import { useWalletStore } from '@/wallet/walletStore';

type IconName = ComponentProps<typeof MaterialCommunityIcons>['name'];

function tabIcon(name: IconName) {
  return function TabIcon({ color, size }: { color: ColorValue; size: number }) {
    return <MaterialCommunityIcons name={name} color={color} size={size} />;
  };
}

/** The main app is only reachable once the wallet is registered on-chain with this phone's encryption key. */
export default function TabsLayout() {
  const onboarding = useOnboardingState();
  const banned = useSessionStore((state) => state.banned);
  const me = useWalletStore((state) => state.address);
  // Unread messages across all chats, for the tab badge (SDD §6.13); only once the user is signed up.
  const conversations = useConversations(onboarding.kind === 'complete' && !banned);
  const unread = useUnreadSync(conversations.data, me);

  switch (onboarding.kind) {
    case 'no-wallet':
      return <Redirect href="/welcome" />;
    case 'needs-registration':
    case 'needs-key-update':
      return <Redirect href="/register" />;
    case 'checking':
      return <LoadingScreen label="Checking your wallet on the blockchain…" />;
    case 'error':
      return <ErrorScreen message={onboarding.message} onRetry={onboarding.retry} />;
  }

  // Blocked by an administrator: nothing in the app works until the block is lifted.
  if (banned) return <BlockedScreen />;

  return (
    <>
      <Tabs screenOptions={{ headerRight: () => <NotificationBell /> }}>
        <Tabs.Screen name="index" options={{ title: 'Chats', tabBarIcon: tabIcon('message-text-outline'), tabBarBadge: unread > 0 ? (unread > 99 ? '99+' : unread) : undefined }} />
        <Tabs.Screen name="search" options={{ title: 'Search', tabBarIcon: tabIcon('account-search-outline') }} />
        <Tabs.Screen name="groups" options={{ title: 'Groups', tabBarIcon: tabIcon('account-group-outline') }} />
        <Tabs.Screen name="market" options={{ title: 'Market', tabBarIcon: tabIcon('chart-line') }} />
        <Tabs.Screen name="activity" options={{ title: 'Activity', tabBarIcon: tabIcon('history') }} />
        <Tabs.Screen name="settings" options={{ title: 'Settings', tabBarIcon: tabIcon('cog-outline') }} />
      </Tabs>
    </>
  );
}
