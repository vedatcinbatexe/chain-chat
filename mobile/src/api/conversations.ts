import { useQuery } from '@tanstack/react-query';
import type { Address, Hex } from 'viem';

import { authedRequest } from './authed';

/** A stored message as returned by the backend (ChatHub / ConversationEndpoints). uint64 values are decimal strings. */
export interface MessageDto {
  id: number;
  conversationId: Hex;
  sender: Address;
  seq: string;
  prevHash: Hex;
  /** The server's claim — apps recompute it from the fields below and never trust this value alone. */
  messageHash: Hex;
  ciphertext: Hex;
  signature: Hex;
  clientTimestamp: string;
  serverReceivedAt: string;
  /** The server's view of a payment message (apps also check the receipt on-chain themselves). */
  payment?: PaymentDto | null;
  /** Emoji reactions (metadata visible to the server), grouped by emoji. */
  reactions?: ReactionSummary[];
  /** Set when the sender deleted the message; `ciphertext` is then empty ("0x"). */
  deletedAt?: string | null;
  /** keccak256 of the erased ciphertext of a deleted message — enough to recompute its hash and check its signature. */
  ciphertextHash?: Hex | null;
}

export interface ReactionSummary {
  emoji: string;
  addresses: Address[];
}

export interface PaymentDto {
  txHash: Hex;
  status: 'Pending' | 'Confirmed' | 'Failed';
  /** The asset that was paid (ETH, CHAT, USD, …), once confirmed. */
  asset?: string | null;
  /** On-chain amount in wei (decimal string), once confirmed. */
  amount: string | null;
  blockNumber: number | null;
  failureReason: string | null;
}

export interface ConversationSummary {
  id: Hex;
  type: 'Direct' | 'Group';
  /** Set for 1:1 conversations. */
  peer: { address: Address; username: string } | null;
  /** Set for groups. */
  group: { name: string; memberCount: number } | null;
  lastMessage: MessageDto | null;
  /** Messages from others the user has not seen yet (SDD §6.13). */
  unreadCount: number;
  /** The user's read bookmark (a message id): "New messages" starts after it. */
  readUpTo: number;
  /** Every other member received / read the messages up to these ids — the ticks on the user's own messages. */
  othersDeliveredUpTo: number;
  othersReadUpTo: number;
}

/** One member's receipt bookmarks (message ids), from GET /conversations/{id}/receipts or a ReceiptChanged event. */
export interface ReceiptEntry {
  address: Address;
  username: string | null;
  deliveredUpTo: number;
  readUpTo: number;
}

export const conversationsQueryKey = ['conversations'] as const;
export const messagesQueryKey = (conversationId: string) => ['messages', conversationId.toLowerCase()] as const;
export const receiptsQueryKey = (conversationId: string) => ['receipts', conversationId.toLowerCase()] as const;

export function useConversations(enabled = true) {
  return useQuery({
    queryKey: conversationsQueryKey,
    enabled,
    queryFn: () => authedRequest<ConversationSummary[]>('/api/v1/conversations'),
  });
}

/** Every member's delivered and read bookmarks; [] for a conversation that does not exist yet. Kept live by ReceiptChanged. */
export function useReceipts(conversationId: string | null) {
  return useQuery({
    queryKey: receiptsQueryKey(conversationId ?? ''),
    enabled: !!conversationId,
    queryFn: async () => {
      try {
        return await authedRequest<ReceiptEntry[]>(`/api/v1/conversations/${conversationId}/receipts`);
      } catch (error) {
        if ((error as { status?: number }).status === 404) return [];
        throw error;
      }
    },
  });
}

/** The latest messages of a conversation, oldest first. Returns [] for a conversation that does not exist yet. */
export async function fetchMessages(conversationId: string, limit = 100): Promise<MessageDto[]> {
  try {
    return await authedRequest<MessageDto[]>(`/api/v1/conversations/${conversationId}/messages?limit=${limit}`);
  } catch (error) {
    if ((error as { status?: number }).status === 404) return [];
    throw error;
  }
}

export function useMessages(conversationId: string | null) {
  return useQuery({
    queryKey: messagesQueryKey(conversationId ?? ''),
    enabled: !!conversationId,
    queryFn: () => fetchMessages(conversationId!),
  });
}
