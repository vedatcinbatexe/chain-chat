import { useRouter } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';
import { Icon, Text, useTheme } from 'react-native-paper';

import type { ConversationSummary } from '@/api/conversations';
import { UserAvatar } from '@/components/UserAvatar';
import { decrypt, decryptGroupMessage, isGroupMessageFor } from '@/crypto';
import { getEncryptionKeyPair, useWalletStore } from '@/wallet/walletStore';
import { describeTyping, useIsOnline, useTypingAddresses } from '../liveStore';
import { messageBody } from '../content';
import { deliveryState, READ_BLUE } from '../receipts';
import { useMemberKeys } from '../useMemberKeys';
import { formatMessageTime } from '../usePeer';

/**
 * One row of the chat list, for a 1:1 chat or a group. The preview is decrypted on the phone with the sender's
 * on-chain key; full signature and chain checks happen in the chat screen.
 */
export function ConversationRow({ conversation }: { conversation: ConversationSummary }) {
  const theme = useTheme();
  const router = useRouter();
  const me = useWalletStore((state) => state.address);
  const last = conversation.lastMessage;
  const isGroup = conversation.type === 'Group';
  const peerOnline = useIsOnline(conversation.peer?.address);
  const typing = useTypingAddresses(conversation.id);
  // Typing names a group's members; a 1:1 chat has only one person who can be typing.
  const { keys: typistKeys } = useMemberKeys(isGroup ? typing : []);
  const typingText = typing.length === 0 ? null : isGroup ? describeTyping(typing.map((a) => (typistKeys[a]?.username ? `@${typistKeys[a].username}` : 'Someone'))) : 'typing…';

  // Whose key decrypts the preview: the peer's (1:1, both directions) or the sender's (group).
  const keyOwner = isGroup ? last?.sender : conversation.peer?.address;
  const { keys } = useMemberKeys(keyOwner ? [keyOwner] : []);
  const key = keyOwner ? keys[keyOwner.toLowerCase()] : undefined;

  let text: string | null = null;
  if (last && !last.deletedAt && key && me) {
    const secret = getEncryptionKeyPair().secretKey;
    text = isGroup ? decryptGroupMessage(last.ciphertext, me, key.encryptionKey, secret) : decrypt(last.ciphertext, key.encryptionKey, secret);
  }
  const body = messageBody(text);
  const mine = last?.sender.toLowerCase() === me?.toLowerCase();
  const author = mine ? 'You: ' : isGroup && key ? `${key.username}: ` : '';
  const deleted = !!last?.deletedAt;
  const beforeJoining = isGroup && !!last && !deleted && !!me && body === null && !isGroupMessageFor(last.ciphertext, me);
  const preview = !last ? (isGroup ? 'No messages yet — say hello' : 'No messages yet') : deleted ? `${author}🚫 Message deleted` : beforeJoining ? 'You joined — say hello' : body === null ? '🔒 Encrypted message' : `${author}${body}`;

  const title = isGroup ? conversation.group!.name : `@${conversation.peer!.username}`;
  const unread = conversation.unreadCount;
  // Ticks on the user's own last message: has it reached, or been read by, everyone else?
  const delivery = mine && last && !deleted ? deliveryState(last.id, { deliveredUpTo: conversation.othersDeliveredUpTo, readUpTo: conversation.othersReadUpTo }) : null;
  const open = () =>
    isGroup
      ? router.push({ pathname: '/group/[id]', params: { id: conversation.id } })
      : router.push({ pathname: '/chat/[address]', params: { address: conversation.peer!.address } });

  return (
    <Pressable onPress={open} style={[styles.row, { backgroundColor: theme.colors.elevation.level1 }]}>
      {isGroup ? (
        <UserAvatar username={conversation.group!.name} address={conversation.id} icon="account-group" size={48} />
      ) : (
        <UserAvatar username={conversation.peer!.username} address={conversation.peer!.address} online={peerOnline} size={48} />
      )}
      <View style={styles.text}>
        <View style={styles.line}>
          <Text variant="titleMedium" style={[styles.title, unread > 0 && styles.unreadTitle]} numberOfLines={1}>
            {title}
          </Text>
          {last && (
            <Text variant="labelSmall" style={{ color: unread > 0 ? theme.colors.primary : theme.colors.onSurfaceVariant, fontWeight: unread > 0 ? '700' : '400' }}>
              {formatMessageTime(Number(last.clientTimestamp))}
            </Text>
          )}
        </View>
        <View style={styles.line}>
          {isGroup && (
            <View style={[styles.members, { backgroundColor: theme.colors.surfaceVariant }]}>
              <Icon source="account-multiple" size={12} color={theme.colors.onSurfaceVariant} />
              <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant }}>
                {conversation.group!.memberCount}
              </Text>
            </View>
          )}
          {delivery && !typingText && (
            <Icon
              source={delivery === 'sent' ? 'check' : 'check-all'}
              size={16}
              color={delivery === 'read' ? READ_BLUE : theme.colors.onSurfaceVariant}
            />
          )}
          {typingText ? (
            <Text variant="bodyMedium" style={[styles.preview, styles.typing, { color: theme.colors.secondary }]} numberOfLines={1}>
              {typingText}
            </Text>
          ) : (
            <Text variant="bodyMedium" style={[styles.preview, { color: unread > 0 ? theme.colors.onSurface : theme.colors.onSurfaceVariant }, unread > 0 && styles.unreadPreview]} numberOfLines={1}>
              {preview}
            </Text>
          )}
          {unread > 0 && (
            <View style={[styles.badge, { backgroundColor: theme.colors.primary }]} accessibilityLabel={`${unread} unread`}>
              <Text variant="labelSmall" style={[styles.badgeText, { color: theme.colors.onPrimary }]}>
                {unread > 99 ? '99+' : unread}
              </Text>
            </View>
          )}
        </View>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12, borderRadius: 18, marginBottom: 8 },
  text: { flex: 1, minWidth: 0, gap: 4 },
  line: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  title: { flex: 1, fontWeight: '600' },
  preview: { flex: 1 },
  unreadTitle: { fontWeight: '800' },
  unreadPreview: { fontWeight: '600' },
  typing: { fontStyle: 'italic' },
  badge: { minWidth: 20, height: 20, borderRadius: 10, paddingHorizontal: 6, alignItems: 'center', justifyContent: 'center' },
  badgeText: { fontWeight: '700', fontSize: 11 },
  members: { flexDirection: 'row', alignItems: 'center', gap: 3, paddingHorizontal: 7, paddingVertical: 2, borderRadius: 10 },
});
