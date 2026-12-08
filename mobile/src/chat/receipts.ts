import { useQueryClient } from '@tanstack/react-query';
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { AppState } from 'react-native';

import { conversationsQueryKey, type ConversationSummary, type ReceiptEntry } from '@/api/conversations';
import { reportReceipt, useChatConnectionStore } from './connection';

/** The colour of read ticks, as in most messengers. */
export const READ_BLUE = '#34b7f1';

/** The ticks on one of the user's own messages: ✓ stored, ✓✓ reached every other member, blue ✓✓ read by all of them. */
export type DeliveryState = 'sent' | 'delivered' | 'read';

/** The lowest bookmarks among everyone but the user: a message counts as delivered or read once it is for all of them. */
export function othersProgress(receipts: ReceiptEntry[] | undefined, me: string): { deliveredUpTo: number; readUpTo: number } | null {
  const others = (receipts ?? []).filter((r) => r.address.toLowerCase() !== me.toLowerCase());
  if (others.length === 0) return null;
  return { deliveredUpTo: Math.min(...others.map((r) => r.deliveredUpTo)), readUpTo: Math.min(...others.map((r) => r.readUpTo)) };
}

export function deliveryState(messageId: number, others: { deliveredUpTo: number; readUpTo: number } | null): DeliveryState {
  if (!others) return 'sent';
  if (others.readUpTo >= messageId) return 'read';
  if (others.deliveredUpTo >= messageId) return 'delivered';
  return 'sent';
}

/**
 * Marks a conversation as read up to its newest message while it is on screen and the app is in the foreground,
 * and clears its unread badge right away. Returns the read bookmark from before the chat was opened, so the screen
 * can draw a "New messages" divider that stays put while the user reads.
 */
export function useMarkRead(conversationId: string, newestId: number | null): number | null {
  const queryClient = useQueryClient();
  const connected = useChatConnectionStore((state) => state.status === 'connected');
  const [focused, setFocused] = useState(false);
  const [active, setActive] = useState(AppState.currentState === 'active');
  const [unreadAfter] = useState<number | null>(() => {
    const summary = queryClient.getQueryData<ConversationSummary[]>(conversationsQueryKey)?.find((c) => c.id.toLowerCase() === conversationId.toLowerCase());
    return summary && summary.unreadCount > 0 ? summary.readUpTo : null;
  });

  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      return () => setFocused(false);
    }, []),
  );
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => setActive(state === 'active'));
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    if (!connected || !focused || !active || !newestId) return;
    reportReceipt('MarkRead', conversationId, newestId);
    queryClient.setQueryData<ConversationSummary[]>(conversationsQueryKey, (previous) =>
      previous?.map((c) => (c.id.toLowerCase() === conversationId.toLowerCase() ? { ...c, unreadCount: 0, readUpTo: Math.max(c.readUpTo, newestId) } : c)),
    );
  }, [connected, focused, active, newestId, conversationId, queryClient]);

  return unreadAfter;
}

/**
 * App-wide: reports "delivered" for conversations with messages that arrived while the app was closed (they are
 * delivered once the chat list has them), and returns the total unread count for the Chats tab badge.
 */
export function useUnreadSync(conversations: ConversationSummary[] | undefined, me: string | null): number {
  const connected = useChatConnectionStore((state) => state.status === 'connected');
  const pendingDelivery = (conversations ?? [])
    .filter((c) => c.unreadCount > 0 && c.lastMessage && c.lastMessage.sender.toLowerCase() !== me?.toLowerCase())
    .map((c) => `${c.id}:${c.lastMessage!.id}`)
    .join(',');

  useEffect(() => {
    if (!connected || !pendingDelivery) return;
    for (const entry of pendingDelivery.split(',')) {
      const [id, upTo] = entry.split(':');
      reportReceipt('MarkDelivered', id, Number(upTo));
    }
  }, [connected, pendingDelivery]);

  return (conversations ?? []).reduce((sum, c) => sum + c.unreadCount, 0);
}
