import * as SecureStore from 'expo-secure-store';
import { create } from 'zustand';

import { useFiatValues, type AssetValue, type PriceSource } from '@/api/market';

export type Fiat = 'USD' | 'TRY';

const KEY = 'chainchat.fiat';

function stored(): Fiat {
  try {
    return SecureStore.getItem(KEY) === 'TRY' ? 'TRY' : 'USD';
  } catch {
    return 'USD';
  }
}

interface FiatState {
  currency: Fiat;
  setCurrency: (currency: Fiat) => void;
}

/** The currency balances are valued in. Kept on this phone only. */
export const useFiatStore = create<FiatState>((set) => ({
  currency: stored(),
  setCurrency: (currency) => {
    set({ currency });
    SecureStore.setItemAsync(KEY, currency).catch((error) => console.warn('Could not save the currency choice', error));
  },
}));

/**
 * Used only while the server's prices are not loaded (offline, or an older backend): the same reference prices the
 * server falls back to for assets that never traded (FiatValuation).
 */
const FALLBACK_USD: Record<string, number> = { ETH: 3_600, BTC: 98_000, CHAT: 0.12, USD: 1, TRY: 1 / 42.5 };
const FALLBACK_USD_TRY = 42.5;

export interface Valuation {
  currency: Fiat;
  setCurrency: (currency: Fiat) => void;
  /** Value of one unit of each asset in the chosen currency. */
  prices: Record<string, number>;
  /** Where each asset's price came from. */
  sources: Record<string, AssetValue | undefined>;
  /** Lira per dollar, and whether it is a market rate. */
  usdTry: number;
  usdTrySource: PriceSource;
  /** True until the server's prices arrive (the fallback prices are in use). */
  estimated: boolean;
}

/** Prices for valuing a wallet in the user's chosen currency, from the order book's fiat pairs. */
export function useValuation(): Valuation {
  const values = useFiatValues();
  const { currency, setCurrency } = useFiatStore();
  if (!values.data) {
    const rate = currency === 'TRY' ? FALLBACK_USD_TRY : 1;
    return {
      currency,
      setCurrency,
      prices: Object.fromEntries(Object.entries(FALLBACK_USD).map(([symbol, usd]) => [symbol, usd * rate])),
      sources: {},
      usdTry: FALLBACK_USD_TRY,
      usdTrySource: 'Reference',
      estimated: true,
    };
  }
  return {
    currency,
    setCurrency,
    prices: Object.fromEntries(values.data.assets.map((a) => [a.symbol, currency === 'TRY' ? a.try : a.usd])),
    sources: Object.fromEntries(values.data.assets.map((a) => [a.symbol, a])),
    usdTry: values.data.usdTry,
    usdTrySource: values.data.usdTrySource,
    estimated: false,
  };
}

/** 2,500,000 → "2.5M". Written out by hand: the phone's JavaScript engine does not support compact number formatting. */
function compact(value: number): string {
  const [divisor, suffix] = value >= 1e9 ? [1e9, 'B'] : value >= 1e6 ? [1e6, 'M'] : [1e3, 'K'];
  return `${(value / divisor).toLocaleString('en-US', { maximumFractionDigits: 2 })}${suffix}`;
}

const SIGN: Record<Fiat, string> = { USD: '$', TRY: '₺' };

/** "$1,234.50", "₺52,481.25", or "$2.5M" once the number is too long to read at a glance. */
export function formatFiat(value: number, currency: Fiat): string {
  const sign = SIGN[currency];
  if (value >= 100_000) return `${sign}${compact(value)}`;
  return `${sign}${value.toLocaleString('en-US', { minimumFractionDigits: value > 0 && value < 1000 ? 2 : 0, maximumFractionDigits: 2 })}`;
}

/** A unit price: more decimals for small prices, so CHAT at $0.12 does not show as $0. */
export function formatUnitPrice(value: number, currency: Fiat): string {
  const sign = SIGN[currency];
  if (value >= 1000) return `${sign}${value.toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
  return `${sign}${value.toLocaleString('en-US', { maximumSignificantDigits: 4 })}`;
}
