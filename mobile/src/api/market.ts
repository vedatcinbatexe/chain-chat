import { useQuery } from '@tanstack/react-query';
import type { Address, Hex } from 'viem';

import { authedRequest } from './authed';

/** Matches GET /api/v1/market/pairs (backend MarketEndpoints). Prices are quote per one base. */
export interface MarketPair {
  base: string;
  quote: string;
  openOrders: number;
  trades: number;
  lastPrice: number | null;
  lastTradeAt: string | null;
}

/** One open order. An "ask" sells the base (a taker buys it); a "bid" buys the base (a taker sells it). Amounts in wei. */
export interface BookEntry {
  orderId: number;
  side: 'ask' | 'bid';
  maker: Address;
  makerUsername: string | null;
  baseRemaining: string;
  quoteRemaining: string;
  baseAmount: string;
  price: number;
  expiresAt: string;
  createdAt: string;
}

export interface OrderBook {
  base: string;
  quote: string;
  asks: BookEntry[];
  bids: BookEntry[];
}

/** One fill. "buy" when the taker bought the base, "sell" when the taker sold it. Amounts in wei. */
export interface Trade {
  orderId: number;
  side: 'buy' | 'sell';
  maker: Address;
  makerUsername: string | null;
  taker: Address;
  takerUsername: string | null;
  baseAmount: string;
  quoteAmount: string;
  price: number;
  txHash: Hex;
  filledAt: string;
}

/** One order the matching engine takes part of. Amounts in wei. */
export interface QuoteLeg {
  orderId: number;
  maker: Address;
  makerUsername: string | null;
  /** Of the order's sell asset: what the taker receives from it. */
  sellAmount: string;
  /** Of the order's buy asset: what the taker pays this maker. */
  pay: string;
  price: number;
}

/** Matches GET /api/v1/market/quote: the matching engine's answer for a market buy or sell. Amounts in wei. */
export interface MarketQuote {
  side: 'buy' | 'sell';
  base: string;
  quote: string;
  requested: string;
  baseAmount: string;
  quoteAmount: string;
  averagePrice: number;
  /** False when the book holds less than requested: only `baseAmount` can be traded. */
  complete: boolean;
  legs: QuoteLeg[];
}

export const fetchMarketQuote = (base: string, quote: string, side: 'buy' | 'sell', amount: bigint) =>
  authedRequest<MarketQuote>(`/api/v1/market/quote?base=${encodeURIComponent(base)}&quote=${encodeURIComponent(quote)}&side=${side}&amount=${amount}`);

/** Everything under ['market'] is refetched when the server reports a MarketChanged event. */
const REFRESH_MS = 10_000;

export function useMarketPairs() {
  return useQuery({
    queryKey: ['market', 'pairs'],
    queryFn: () => authedRequest<MarketPair[]>('/api/v1/market/pairs'),
    refetchInterval: REFRESH_MS,
  });
}

export function useOrderBook(base: string | null, quote: string | null) {
  return useQuery({
    queryKey: ['market', 'book', base, quote],
    enabled: !!base && !!quote,
    queryFn: () => authedRequest<OrderBook>(`/api/v1/market/book?base=${encodeURIComponent(base!)}&quote=${encodeURIComponent(quote!)}`),
    refetchInterval: REFRESH_MS,
  });
}

export function useTrades(base: string | null, quote: string | null) {
  return useQuery({
    queryKey: ['market', 'trades', base, quote],
    enabled: !!base && !!quote,
    queryFn: () => authedRequest<Trade[]>(`/api/v1/market/trades?base=${encodeURIComponent(base!)}&quote=${encodeURIComponent(quote!)}&limit=50`),
    refetchInterval: REFRESH_MS,
  });
}
