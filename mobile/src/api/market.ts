import { useQuery } from '@tanstack/react-query';
import type { Address, Hex } from 'viem';

import { authedRequest } from './authed';

/** Matches GET /api/v1/market/pairs (backend MarketEndpoints). Prices are quote per one base. */
export interface MarketPair {
  base: string;
  quote: string;
  openOrders: number;
  /** Fills in the last 24 hours. */
  trades: number;
  lastPrice: number | null;
  lastTradeAt: string | null;
  /** Last price against the first trade of the last 24 hours, as a share (0.012 = +1.2 %). */
  change24h: number | null;
  high24h: number | null;
  low24h: number | null;
  /** Base and quote traded in the last 24 hours, in whole units. */
  volume24h: number;
  quoteVolume24h: number;
  /** Half-hourly closes of the last 24 hours, oldest first. */
  sparkline: number[];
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

/** `limit` (quote per base, e.g. "2000.5") keeps only orders at that price or better: asks at or below it, bids at or above it. */
export const fetchMarketQuote = (base: string, quote: string, side: 'buy' | 'sell', amount: bigint, limit?: string) =>
  authedRequest<MarketQuote>(
    `/api/v1/market/quote?base=${encodeURIComponent(base)}&quote=${encodeURIComponent(quote)}&side=${side}&amount=${amount}${limit ? `&limit=${encodeURIComponent(limit)}` : ''}`,
  );
/** Matches GET /api/v1/market/history: one of the user's own fills, seen from their side. Amounts in wei. */
export interface MyTrade {
  orderId: number;
  base: string;
  quote: string;
  /** "buy" when the user received the base, "sell" when they gave it. */
  side: 'buy' | 'sell';
  /** "taker" when the user filled someone's order, "maker" when their own order was filled. */
  role: 'maker' | 'taker';
  counterparty: Address;
  counterpartyUsername: string | null;
  baseAmount: string;
  quoteAmount: string;
  price: number;
  txHash: Hex;
  filledAt: string;
}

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

/** The user's own trades, newest first: of one pair, or of every pair when `base` and `quote` are null. */
export function useMyTrades(base: string | null, quote: string | null, enabled = true) {
  return useQuery({
    queryKey: ['market', 'history', base, quote],
    enabled,
    queryFn: () =>
      authedRequest<MyTrade[]>(base && quote ? `/api/v1/market/history?base=${encodeURIComponent(base)}&quote=${encodeURIComponent(quote)}&limit=200` : '/api/v1/market/history?limit=200'),
    refetchInterval: REFRESH_MS,
  });
}

/** Matches GET /api/v1/market/candles: one OHLC bar, prices in quote per base, volumes in whole units. */
export interface Candle {
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
  /** Base traded. */
  volume: number;
  quoteVolume: number;
  /** 0 for a quiet bucket, which repeats the previous close. */
  trades: number;
}

export type CandleInterval = '1m' | '5m' | '15m' | '30m' | '1h' | '4h' | '1d';

/** OHLC candles of a pair, oldest first, kept live by MarketChanged. */
export function useCandles(base: string | null, quote: string | null, interval: CandleInterval, limit: number) {
  return useQuery({
    queryKey: ['market', 'candles', base, quote, interval, limit],
    enabled: !!base && !!quote,
    queryFn: () =>
      authedRequest<Candle[]>(`/api/v1/market/candles?base=${encodeURIComponent(base!)}&quote=${encodeURIComponent(quote!)}&interval=${interval}&limit=${limit}`),
    refetchInterval: REFRESH_MS,
    placeholderData: (previous) => previous,
  });
}

/** Where an asset's fiat value came from (backend FiatValuation). */
export type PriceSource = 'Market' | 'Cross' | 'Reference';

export interface AssetValue {
  symbol: string;
  /** One unit in US dollars. */
  usd: number;
  /** One unit in Turkish lira. */
  try: number;
  source: PriceSource;
  /** The pair the price came from, e.g. "ETH/USD"; null for a reference price. */
  pair: string | null;
}

/** Matches GET /api/v1/market/prices. */
export interface FiatValues {
  /** Lira per dollar. */
  usdTry: number;
  usdTrySource: PriceSource;
  assets: AssetValue[];
}

/** Every asset's value in USD and TRY, from the last trades of its pairs. Refreshed with the rest of the market. */
export function useFiatValues() {
  return useQuery({
    queryKey: ['market', 'prices'],
    queryFn: () => authedRequest<FiatValues>('/api/v1/market/prices'),
    refetchInterval: 15_000,
  });
}
