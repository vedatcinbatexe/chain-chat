import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Keyboard, Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Button, Icon, IconButton, Text, TextInput, useTheme } from 'react-native-paper';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { formatUnits, zeroAddress } from 'viem';

import { fetchMarketQuote, useMarketPairs, useOrderBook, type BookEntry } from '@/api/market';
import { useSystemInfo } from '@/api/system';
import { GAS_RESERVE_WEI, parseAmountInput } from '@/chain/assets';
import { createSwapOrder, fillSwapOrders } from '@/chain/swapDesk';
import { useBalances } from '@/chain/useBalances';
import { notify } from '@/notifications/store';
import { useWalletStore } from '@/wallet/walletStore';
import { formatPrice, formatUnitsShort, shareOf, spread } from './book';
import { NUMERIC, useMarketColors } from './colors';

const HOUR_MS = 60 * 60 * 1000;
/** How long a limit order stays on the book; the user picks one, 7 days by default. */
const EXPIRIES = [
  { label: '1H', text: 'in 1 hour', ms: HOUR_MS },
  { label: '24H', text: 'in 24 hours', ms: 24 * HOUR_MS },
  { label: '7D', text: 'in 7 days', ms: 7 * 24 * HOUR_MS },
  { label: '30D', text: 'in 30 days', ms: 30 * 24 * HOUR_MS },
] as const;
type Expiry = (typeof EXPIRIES)[number];
const ONE = 10n ** 18n;
const SHARES = [25, 50, 75, 100];
/** Levels per side in the mini order book. */
const BOOK_LEVELS = 6;

/** When a limit order placed now expires (ms since epoch). Called from the press handler, never during render. */
function limitOrderExpiry(lifetimeMs: number): number {
  return Date.now() + lifetimeMs;
}

/** An 18-decimals amount as input text: at most 8 decimals, no trailing zeros. */
function toInput(wei: bigint): string {
  const [whole, fraction = ''] = formatUnits(wei, 18).split('.');
  const trimmed = fraction.slice(0, 8).replace(/0+$/, '');
  return trimmed ? `${whole}.${trimmed}` : whole;
}

type Side = 'buy' | 'sell';
type OrderType = 'market' | 'limit';
type Step = 'form' | 'review' | 'done';

interface Props {
  visible: boolean;
  initialSide: Side;
  initialType?: OrderType;
  /** A limit price to start with, e.g. from a tapped order book level. */
  initialPrice?: string;
  base: string;
  quote: string;
  onDismiss: () => void;
}

/**
 * The order terminal: a full-screen ticket with the form beside a live mini order book, and a review step before
 * anything is signed. Two order types:
 * - Market: "buy (or sell) this much of the base now". The server's matching engine picks the best open orders —
 *   several if needed — and prices them exactly as the contract will; the phone settles all of it in one
 *   SwapDesk.fillOrders transaction, which refuses to charge more than the total shown.
 * - Limit: "buy (or sell) this much at this price". It becomes an open SwapDesk order on the book (the same
 *   createOrder a chat offer uses) and waits until someone takes it. A limit price that crosses the book is a
 *   marketable limit order: the engine matches the orders at that price or better, the phone fills them first, and
 *   only the rest is placed on the book — so it never trades worse than the limit.
 */
export function TradeSheet({ visible, initialSide, initialType = 'market', initialPrice = '', base, quote, onDismiss }: Props) {
  const theme = useTheme();
  const colors = useMarketColors();
  const insets = useSafeAreaInsets();
  const queryClient = useQueryClient();
  const system = useSystemInfo();
  const me = useWalletStore((state) => state.address);
  const balances = useBalances(me);
  const book = useOrderBook(visible ? base : null, quote);
  const pairs = useMarketPairs();
  const [side, setSide] = useState<Side>(initialSide);
  const [type, setType] = useState<OrderType>(initialType);
  const [text, setText] = useState('');
  const [priceText, setPriceText] = useState(initialPrice);
  const [totalText, setTotalText] = useState('');
  const [editingTotal, setEditingTotal] = useState(false);
  const [expiry, setExpiry] = useState<Expiry>(EXPIRIES[2]);
  const [debounced, setDebounced] = useState('');
  const [debouncedPrice, setDebouncedPrice] = useState(initialPrice);
  const [step, setStep] = useState<Step>('form');
  const [outcome, setOutcome] = useState<{ title: string; body: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Ask the engine 400 ms after the user stops typing, not on every keystroke.
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebounced(text);
      setDebouncedPrice(priceText);
    }, 400);
    return () => clearTimeout(timer);
  }, [text, priceText]);

  const buying = side === 'buy';
  const sideColor = buying ? colors.up : colors.down;
  const payAsset = buying ? quote : base;
  const receiveAsset = buying ? base : quote;
  const stat = pairs.data?.find((p) => p.base === base && p.quote === quote);

  const amount = parseAmountInput(debounced);
  const match = useQuery({
    queryKey: ['market', 'quote', base, quote, side, amount?.toString()],
    enabled: visible && type === 'market' && !!amount,
    queryFn: () => fetchMarketQuote(base, quote, side, amount!),
  });

  // ETH also pays for gas, so a little of it stays behind.
  const spendableOf = (symbol: string) => {
    const balance = balances.data?.assets.find((a) => a.symbol === symbol);
    if (!balance) return 0n;
    return balance.token ? balance.wei : balance.wei > GAS_RESERVE_WEI ? balance.wei - GAS_RESERVE_WEI : 0n;
  };
  const spendable = spendableOf(payAsset);
  const payInfo = system.data?.assets?.find((a) => a.symbol === payAsset);

  const asks = [...(book.data?.asks ?? [])].sort((a, b) => a.price - b.price);
  const bids = [...(book.data?.bids ?? [])].sort((a, b) => b.price - a.price);
  const bestAsk = asks.length ? asks[0].price : null;
  const bestBid = bids.length ? bids[0].price : null;
  const best = buying ? bestAsk : bestBid;

  // Market order.
  const result = type === 'market' && text.trim() ? match.data : undefined;
  const marketPay = result ? BigInt(buying ? result.quoteAmount : result.baseAmount) : 0n;
  const marketReceive = result ? BigInt(buying ? result.baseAmount : result.quoteAmount) : 0n;
  const impact = result && result.legs.length > 0 && best ? Math.abs(result.averagePrice - best) / best : null;
  const marketReady = !!result && result.legs.length > 0 && marketPay <= spendable && !match.isFetching;

  // Limit order: the user's own price, in quote per base.
  const limitAmount = parseAmountInput(text);
  const limitPrice = parseAmountInput(priceText);
  const limitTotal = limitAmount && limitPrice ? (limitAmount * limitPrice) / ONE : 0n;
  const limitPay = buying ? limitTotal : (limitAmount ?? 0n);
  const limitReceive = buying ? (limitAmount ?? 0n) : limitTotal;
  const priceNumber = Number(priceText.trim().replace(',', '.'));
  // Resting orders never match each other, so a price that crosses the book fills what it can now (never worse than
  // the limit) and only the rest goes on the book.
  const crosses = !!limitPrice && (buying ? bestAsk !== null && priceNumber >= bestAsk : bestBid !== null && priceNumber <= bestBid);
  const settled = debounced === text && debouncedPrice === priceText;
  const crossMatch = useQuery({
    queryKey: ['market', 'quote', base, quote, side, amount?.toString(), debouncedPrice],
    enabled: visible && type === 'limit' && crosses && settled && !!amount,
    queryFn: () => fetchMarketQuote(base, quote, side, amount!, debouncedPrice.trim().replace(',', '.')),
  });
  const fill = type === 'limit' && crosses && settled ? crossMatch.data : undefined;
  const fillLegs = fill?.legs ?? [];
  const filledBase = fill ? BigInt(fill.baseAmount) : 0n;
  const fillPay = fill ? BigInt(buying ? fill.quoteAmount : fill.baseAmount) : 0n;
  const fillReceive = fill ? BigInt(buying ? fill.baseAmount : fill.quoteAmount) : 0n;
  const restBase = limitAmount && limitAmount > filledBase ? limitAmount - filledBase : 0n;
  const restTotal = limitPrice ? (restBase * limitPrice) / ONE : 0n;
  const rests = restBase > 0n && restTotal > 0n;
  const totalPay = fillPay + (rests ? (buying ? restTotal : restBase) : 0n);
  const crossPending = crosses && (!fill || crossMatch.isFetching);
  const limitReady = !!limitAmount && !!limitPrice && limitTotal > 0n && !crossPending && (fillLegs.length > 0 || rests) && totalPay <= spendable;
  const ready = type === 'market' ? marketReady : limitReady;

  // The most base the user can trade: their base when selling; their quote at the limit price when buying.
  const maxBase = !buying ? spendableOf(base) : type === 'limit' && limitPrice ? (spendableOf(quote) * ONE) / limitPrice : null;

  const reset = () => {
    setText('');
    setPriceText('');
    setTotalText('');
    setDebounced('');
    setDebouncedPrice('');
    setError(null);
    setOutcome(null);
    setStep('form');
  };
  const close = () => {
    reset();
    setType(initialType);
    onDismiss();
  };
  const refresh = () => Promise.all(['market', 'balances', 'activity'].map((key) => queryClient.invalidateQueries({ queryKey: [key] })));

  // Typing a total works out the amount at the limit price.
  const onTotal = (value: string) => {
    setTotalText(value);
    const total = parseAmountInput(value);
    setText(total && limitPrice ? toInput((total * ONE) / limitPrice) : '');
  };
  const totalValue = editingTotal ? totalText : limitTotal > 0n ? toInput(limitTotal) : '';

  // A tapped book level becomes the limit price.
  const pickLevel = (entry: BookEntry) => {
    setType('limit');
    setPriceText(String(entry.price));
  };

  const executeMarket = async () => {
    if (!result || !marketReady || !payInfo) return;
    setBusy(true);
    setError(null);
    try {
      await fillSwapOrders(
        system.data!,
        payInfo.address ?? zeroAddress,
        result.legs.map((l) => ({ orderId: BigInt(l.orderId), sellAmount: BigInt(l.sellAmount) })),
        marketPay,
      );
      const title = buying ? `Bought ${base}` : `Sold ${base}`;
      const body = `You received ${formatUnitsShort(marketReceive)} ${receiveAsset} for ${formatUnitsShort(marketPay)} ${payAsset} at an average of ${formatPrice(result.averagePrice)} ${quote}.`;
      notify({ kind: 'funds', title, body, route: '/market' });
      setOutcome({ title, body });
      setStep('done');
      await refresh();
    } catch (e) {
      console.warn('The market order failed', e);
      setError('The book changed before your order went through — nothing was charged. Review the new price and try again.');
      await queryClient.invalidateQueries({ queryKey: ['market'] });
    } finally {
      setBusy(false);
    }
  };

  const placeLimit = async () => {
    const baseInfo = system.data?.assets?.find((a) => a.symbol === base);
    const quoteInfo = system.data?.assets?.find((a) => a.symbol === quote);
    if (!limitReady || !baseInfo || !quoteInfo || !payInfo) return;
    setBusy(true);
    setError(null);
    let filled = false;
    try {
      // 1. Take the orders at the limit or better; fillOrders refuses to charge more than quoted.
      if (fillLegs.length > 0) {
        await fillSwapOrders(
          system.data!,
          payInfo.address ?? zeroAddress,
          fillLegs.map((l) => ({ orderId: BigInt(l.orderId), sellAmount: BigInt(l.sellAmount) })),
          fillPay,
        );
        filled = true;
      }
      // 2. Rest the remainder on the book at the limit price.
      if (rests) {
        const baseLeg = { asset: baseInfo, amount: restBase };
        const quoteLeg = { asset: quoteInfo, amount: restTotal };
        await createSwapOrder(system.data!, buying ? quoteLeg : baseLeg, buying ? baseLeg : quoteLeg, limitOrderExpiry(expiry.ms));
      }
      const parts = [
        filled ? `${buying ? 'Bought' : 'Sold'} ${formatUnitsShort(filledBase)} ${base} for ${formatUnitsShort(buying ? fillPay : fillReceive)} ${quote}.` : null,
        rests ? `${buying ? 'Buy' : 'Sell'} ${formatUnitsShort(restBase)} ${base} @ ${priceText.trim()} ${quote} is on the book, expiring ${expiry.text}.` : null,
      ];
      const title = filled ? (buying ? `Bought ${base}` : `Sold ${base}`) : 'Order placed';
      const body = parts.filter(Boolean).join(' ');
      notify({ kind: 'funds', title, body, route: '/market' });
      setOutcome({ title, body });
      setStep('done');
      await refresh();
    } catch (e) {
      console.warn('The limit order failed', e);
      if (filled) {
        setError(`${formatUnitsShort(filledBase)} ${base} filled, but the rest could not be placed on the book — place it again.`);
        await refresh();
      } else {
        setError(crosses ? 'The book changed before your order went through — nothing was charged. Review and try again.' : 'The order could not be placed — nothing was charged.');
        await queryClient.invalidateQueries({ queryKey: ['market'] });
      }
    } finally {
      setBusy(false);
    }
  };

  // One line under the inputs that explains why the button is off, or what will happen.
  const notice: { tone: 'error' | 'info'; text: string } | null =
    type === 'market'
      ? !text.trim() || !result
        ? null
        : result.legs.length === 0
          ? { tone: 'info', text: `No ${buying ? 'sell' : 'buy'} orders for ${base} right now. Place a limit order and wait for a taker.` }
          : marketPay > spendable
            ? { tone: 'error', text: `Insufficient ${payAsset}: this needs ${formatUnitsShort(marketPay)}.` }
            : !result.complete
              ? { tone: 'info', text: `Only ${formatUnitsShort(result.baseAmount)} ${base} is available — the order is reduced to that.` }
              : null
      : !limitAmount || !limitPrice
        ? null
        : (crosses ? totalPay : limitPay) > spendable && !crossPending
          ? { tone: 'error', text: `Insufficient ${payAsset}: this needs ${formatUnitsShort(crosses ? totalPay : limitPay)}.` }
          : crosses
            ? { tone: 'info', text: `${buying ? 'Asks' : 'Bids'} at your price or better fill now (best ${formatPrice(best!)}); the rest waits on the book at your price.` }
            : null;

  const row = (label: string, value: string, strong = false, valueColor?: string) => (
    <View style={[styles.row, { borderBottomColor: colors.line }]} key={label}>
      <Text variant="bodySmall" style={{ color: colors.muted }}>
        {label}
      </Text>
      <Text variant={strong ? 'titleSmall' : 'bodyMedium'} style={[NUMERIC, styles.valueText, strong && styles.bold, valueColor ? { color: valueColor } : null]} numberOfLines={1}>
        {value}
      </Text>
    </View>
  );

  const verb = buying ? 'Buy' : 'Sell';
  const orderSize = type === 'market' ? (result ? formatUnitsShort(result.baseAmount) : '') : limitAmount ? formatUnitsShort(limitAmount) : '';

  // ── Pieces ────────────────────────────────────────────────────────────────

  const header = (
    <View style={[styles.header, { borderBottomColor: colors.line }]}>
      <IconButton icon="close" size={22} onPress={close} disabled={busy} accessibilityLabel="Close" style={styles.headerButton} />
      <View style={styles.headerTitle}>
        <Text variant="titleMedium" style={styles.bold}>
          {base}
          <Text style={{ color: colors.muted }}> / {quote}</Text>
        </Text>
        <View style={styles.headerTicker}>
          <Text variant="labelMedium" style={[NUMERIC, styles.bold]}>
            {stat?.lastPrice != null ? formatPrice(stat.lastPrice) : '—'}
          </Text>
          {stat?.change24h != null && (
            <Text variant="labelMedium" style={[NUMERIC, styles.bold, { color: stat.change24h >= 0 ? colors.up : colors.down }]}>
              {stat.change24h >= 0 ? '+' : ''}
              {(stat.change24h * 100).toFixed(2)}%
            </Text>
          )}
        </View>
      </View>
      <View style={styles.headerButton} />
    </View>
  );

  const levelRow = (entry: BookEntry, max: number, ask: boolean) => {
    const size = Number(formatUnits(BigInt(entry.baseRemaining), 18));
    const tone = ask ? colors.down : colors.up;
    return (
      <Pressable key={entry.orderId} onPress={() => pickLevel(entry)} style={styles.level} accessibilityRole="button" accessibilityLabel={`${ask ? 'Ask' : 'Bid'} ${formatPrice(entry.price)}, use as limit price`}>
        <View style={[styles.levelBar, { width: `${max > 0 ? Math.max(4, (size / max) * 100) : 0}%`, backgroundColor: ask ? colors.downSoft : colors.upSoft }]} />
        <Text variant="labelSmall" style={[NUMERIC, styles.levelPrice, { color: tone }]} numberOfLines={1}>
          {formatPrice(entry.price)}
        </Text>
        <Text variant="labelSmall" style={[NUMERIC, styles.levelSize]} numberOfLines={1}>
          {size.toLocaleString('en-US', { maximumFractionDigits: size >= 100 ? 0 : 3 })}
        </Text>
      </Pressable>
    );
  };

  const topAsks = asks.slice(0, BOOK_LEVELS);
  const topBids = bids.slice(0, BOOK_LEVELS);
  const maxSize = Math.max(0, ...[...topAsks, ...topBids].map((e) => Number(formatUnits(BigInt(e.baseRemaining), 18))));
  const gap = spread(asks, bids);
  const miniBook = (
    <View style={[styles.book, { borderColor: colors.line, backgroundColor: colors.panel }]}>
      <View style={styles.bookHead}>
        <Text variant="labelSmall" style={{ color: colors.muted }}>
          Price
        </Text>
        <Text variant="labelSmall" style={{ color: colors.muted }}>
          {base}
        </Text>
      </View>
      <View style={styles.bookSide}>
        {Array.from({ length: BOOK_LEVELS - topAsks.length }, (_, i) => (
          <View key={`ask-pad-${i}`} style={styles.level} />
        ))}
        {[...topAsks].reverse().map((a) => levelRow(a, maxSize, true))}
      </View>
      <View style={[styles.mid, { borderColor: colors.line }]}>
        <Text variant="titleSmall" style={[NUMERIC, styles.bold, { color: stat?.change24h != null && stat.change24h < 0 ? colors.down : colors.up }]} numberOfLines={1}>
          {stat?.lastPrice != null ? formatPrice(stat.lastPrice) : '—'}
        </Text>
        <Text variant="labelSmall" style={[NUMERIC, { color: colors.muted }]} numberOfLines={1}>
          {gap !== null ? `Spread ${(gap * 100).toFixed(2)}%` : 'No spread'}
        </Text>
      </View>
      <View style={styles.bookSide}>
        {topBids.map((b) => levelRow(b, maxSize, false))}
        {Array.from({ length: BOOK_LEVELS - topBids.length }, (_, i) => (
          <View key={`bid-pad-${i}`} style={styles.level} />
        ))}
      </View>
      <Text variant="labelSmall" style={[styles.bookHint, { color: colors.muted }]}>
        Tap a level to set the price
      </Text>
    </View>
  );

  const segmented = (
    <View style={[styles.sideTabs, { backgroundColor: theme.colors.surfaceVariant }]}>
      {(['buy', 'sell'] as const).map((s) => {
        const active = side === s;
        return (
          <Pressable key={s} onPress={() => setSide(s)} style={[styles.sideTab, active && { backgroundColor: s === 'buy' ? colors.up : colors.down }]} accessibilityRole="tab" accessibilityState={{ selected: active }}>
            <Text variant="labelLarge" style={[styles.bold, { color: active ? '#ffffff' : colors.muted }]}>
              {s === 'buy' ? `Buy ${base}` : `Sell ${base}`}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );

  const form = (
    <View style={styles.form}>
      <View style={[styles.typeTabs, { borderBottomColor: colors.line }]}>
        {(['market', 'limit'] as const).map((t) => {
          const active = type === t;
          return (
            <Pressable key={t} onPress={() => setType(t)} style={[styles.typeTab, active && { borderBottomColor: sideColor }]} accessibilityRole="tab" accessibilityState={{ selected: active }}>
              <Text variant="labelLarge" style={{ color: active ? theme.colors.onSurface : colors.muted, fontWeight: active ? '700' : '500' }}>
                {t === 'market' ? 'Market' : 'Limit'}
              </Text>
            </Pressable>
          );
        })}
      </View>

      <View style={styles.available}>
        <Text variant="labelSmall" style={{ color: colors.muted }}>
          Available
        </Text>
        <Text variant="labelSmall" style={[NUMERIC, styles.bold]} numberOfLines={1}>
          {formatUnitsShort(spendable)} {payAsset}
        </Text>
      </View>

      {type === 'limit' ? (
        <View>
          <TextInput mode="outlined" dense label="Price" keyboardType="decimal-pad" value={priceText} onChangeText={setPriceText} right={<TextInput.Affix text={quote} />} style={NUMERIC} />
          <View style={styles.refs}>
            {bestBid !== null && (
              <Pressable onPress={() => setPriceText(String(bestBid))} hitSlop={6}>
                <Text variant="labelSmall" style={[NUMERIC, { color: colors.up }]}>
                  Bid {formatPrice(bestBid)}
                </Text>
              </Pressable>
            )}
            {bestAsk !== null && (
              <Pressable onPress={() => setPriceText(String(bestAsk))} hitSlop={6}>
                <Text variant="labelSmall" style={[NUMERIC, { color: colors.down }]}>
                  Ask {formatPrice(bestAsk)}
                </Text>
              </Pressable>
            )}
          </View>
        </View>
      ) : (
        <View style={[styles.marketPrice, { borderColor: colors.line, backgroundColor: theme.colors.surfaceVariant }]}>
          <Text variant="labelSmall" style={{ color: colors.muted }}>
            Price
          </Text>
          <Text variant="bodyMedium" style={[NUMERIC, styles.bold]} numberOfLines={1}>
            {result && result.legs.length > 0 ? `≈ ${formatPrice(result.averagePrice)}` : best !== null ? `Market · ${formatPrice(best)}` : 'Market'}
          </Text>
        </View>
      )}

      <TextInput mode="outlined" dense label="Amount" keyboardType="decimal-pad" value={text} onChangeText={setText} right={<TextInput.Affix text={base} />} style={NUMERIC} />

      {maxBase !== null && maxBase > 0n && (
        <View style={styles.shares}>
          {SHARES.map((share) => (
            <Pressable key={share} onPress={() => setText(toInput(shareOf(maxBase, share)))} style={[styles.share, { borderColor: colors.line }]} accessibilityRole="button">
              <Text variant="labelSmall" style={[NUMERIC, { color: colors.muted }]}>
                {share === 100 ? 'Max' : `${share}%`}
              </Text>
            </Pressable>
          ))}
        </View>
      )}

      {type === 'limit' && (
        <>
          <TextInput
            mode="outlined"
            dense
            label="Total"
            keyboardType="decimal-pad"
            value={totalValue}
            onFocus={() => {
              setTotalText(totalValue);
              setEditingTotal(true);
            }}
            onBlur={() => setEditingTotal(false)}
            onChangeText={onTotal}
            disabled={!limitPrice}
            right={<TextInput.Affix text={quote} />}
            style={NUMERIC}
          />
          <View>
            <Text variant="labelSmall" style={[styles.fieldLabel, { color: colors.muted }]}>
              Good for
            </Text>
            <View style={styles.shares}>
              {EXPIRIES.map((e) => {
                const active = e.label === expiry.label;
                return (
                  <Pressable key={e.label} onPress={() => setExpiry(e)} style={[styles.share, { borderColor: active ? sideColor : colors.line }, active && { backgroundColor: buying ? colors.upSoft : colors.downSoft }]} accessibilityRole="button" accessibilityState={{ selected: active }}>
                    <Text variant="labelSmall" style={[styles.bold, { color: active ? sideColor : colors.muted }]}>
                      {e.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>
        </>
      )}
    </View>
  );

  const summary = (
    <View style={[styles.summary, { borderColor: colors.line }]}>
      <Text variant="labelSmall" style={[styles.caps, styles.summaryTitle, { color: colors.muted }]}>
        Order summary
      </Text>
      {type === 'market' ? (
        match.isFetching && !result ? (
          <Text variant="bodySmall" style={[styles.placeholder, { color: colors.muted }]}>
            Matching against the order book…
          </Text>
        ) : !result || result.legs.length === 0 ? (
          <Text variant="bodySmall" style={[styles.placeholder, { color: colors.muted }]}>
            {best !== null ? `Best ${buying ? 'ask' : 'bid'}: ${formatPrice(best)} ${quote}. ` : ''}Enter an amount — the best orders are matched for you.
          </Text>
        ) : (
          <>
            {row('Average price', `${formatPrice(result.averagePrice)} ${quote}`)}
            {impact !== null && row('Price impact', `${(impact * 100).toFixed(2)}%`, false, impact > 0.02 ? colors.down : undefined)}
            {row('Orders matched', String(result.legs.length))}
            {row(buying ? 'You pay' : 'You sell', `${formatUnitsShort(marketPay)} ${payAsset}`, true)}
            {row('You receive', `${formatUnitsShort(marketReceive)} ${receiveAsset}`, true, sideColor)}
          </>
        )
      ) : !limitAmount || !limitPrice ? (
        <Text variant="bodySmall" style={[styles.placeholder, { color: colors.muted }]}>
          Set a price and an amount. The order rests on the book until someone {buying ? 'sells' : 'buys'} at your price.
        </Text>
      ) : crosses ? (
        crossPending ? (
          <Text variant="bodySmall" style={[styles.placeholder, { color: colors.muted }]}>
            Matching against the order book…
          </Text>
        ) : (
          <>
            {row('Fills now', fillLegs.length > 0 ? `${formatUnitsShort(filledBase)} ${base} @ ${formatPrice(fill!.averagePrice)}` : '—', false, fillLegs.length > 0 ? sideColor : undefined)}
            {row('Rests on the book', rests ? `${formatUnitsShort(restBase)} ${base} @ ${formatPrice(priceNumber)}` : '—')}
            {row(buying ? 'You pay' : 'You sell', `${formatUnitsShort(totalPay)} ${payAsset}`, true)}
            {row('You receive now', `${formatUnitsShort(fillReceive)} ${receiveAsset}`, true, sideColor)}
            {rests && row('Then, when filled', `${formatUnitsShort(buying ? restBase : restTotal)} ${receiveAsset}`)}
          </>
        )
      ) : (
        <>
          {row(buying ? 'You lock' : 'You sell', `${formatUnitsShort(limitPay)} ${payAsset}`, true)}
          {row('You receive when filled', `${formatUnitsShort(limitReceive)} ${receiveAsset}`, true, sideColor)}
          {row('Expires', `${expiry.text} · cancel any time`)}
        </>
      )}
    </View>
  );

  const noticeBox = (notice || error) && (
    <View style={[styles.notice, { backgroundColor: error || notice?.tone === 'error' ? colors.downSoft : theme.colors.surfaceVariant }]}>
      <Icon source={error || notice?.tone === 'error' ? 'alert-circle-outline' : 'information-outline'} size={16} color={error || notice?.tone === 'error' ? colors.down : colors.muted} />
      <Text variant="bodySmall" style={[styles.flex, { color: error || notice?.tone === 'error' ? colors.down : theme.colors.onSurfaceVariant }]}>
        {error ?? notice?.text}
      </Text>
    </View>
  );

  // The review step: everything that will be signed, in one table.
  const reviewRows: [string, string, string?][] =
    type === 'market' && result
      ? [
          ['Order', `${verb} · Market`, sideColor],
          ['Pair', `${base} / ${quote}`],
          ['Amount', `${formatUnitsShort(result.baseAmount)} ${base}`],
          ['Average price', `${formatPrice(result.averagePrice)} ${quote}`],
          ...(impact !== null ? ([['Price impact', `${(impact * 100).toFixed(2)}%`, impact > 0.02 ? colors.down : undefined]] as [string, string, string?][]) : []),
          ['Orders matched', String(result.legs.length)],
          [buying ? 'You pay (at most)' : 'You sell', `${formatUnitsShort(marketPay)} ${payAsset}`],
          ['You receive', `${formatUnitsShort(marketReceive)} ${receiveAsset}`, sideColor],
          ['Settlement', 'One transaction · SwapDesk.fillOrders'],
        ]
      : [
          ['Order', `${verb} · Limit${crosses ? ' (marketable)' : ''}`, sideColor],
          ['Pair', `${base} / ${quote}`],
          ['Amount', `${limitAmount ? formatUnitsShort(limitAmount) : '—'} ${base}`],
          ['Limit price', `${formatPrice(priceNumber)} ${quote}`],
          ...(crosses
            ? ([
                ['Fills now', fillLegs.length > 0 ? `${formatUnitsShort(filledBase)} ${base} @ ${formatPrice(fill!.averagePrice)}` : '—'],
                ['Rests on the book', rests ? `${formatUnitsShort(restBase)} ${base}` : '—'],
              ] as [string, string, string?][])
            : []),
          [buying ? (crosses ? 'You pay' : 'You lock') : 'You sell', `${formatUnitsShort(crosses ? totalPay : limitPay)} ${payAsset}`],
          ['You receive', `${formatUnitsShort(crosses ? fillReceive + (rests ? (buying ? restBase : restTotal) : 0n) : limitReceive)} ${receiveAsset}`, sideColor],
          ...(rests || !crosses ? ([['Expires', `${expiry.text} · cancel any time`]] as [string, string, string?][]) : []),
          ['Settlement', [fillLegs.length > 0 ? 'fillOrders' : null, rests ? 'createOrder' : null].filter(Boolean).join(' + ')],
        ];

  const review = (
    <ScrollView contentContainerStyle={styles.reviewContent}>
      <View style={styles.reviewHero}>
        <View style={[styles.reviewBadge, { backgroundColor: buying ? colors.upSoft : colors.downSoft }]}>
          <Icon source={buying ? 'arrow-down-bold' : 'arrow-up-bold'} size={22} color={sideColor} />
        </View>
        <Text variant="labelMedium" style={[styles.caps, { color: colors.muted }]}>
          Confirm order
        </Text>
        <Text variant="headlineSmall" style={[NUMERIC, styles.bold]}>
          {verb} {orderSize} {base}
        </Text>
      </View>
      <View style={[styles.summary, { borderColor: colors.line }]}>{reviewRows.map(([label, value, color]) => row(label, value, false, color))}</View>
      {noticeBox}
      <Text variant="labelSmall" style={[styles.footnote, { color: colors.muted }]}>
        {type === 'market' ? 'The contract never charges more than the amount shown; if the book moves first, nothing is charged.' : 'Your funds stay in the SwapDesk contract until the order fills or you cancel it.'}
      </Text>
    </ScrollView>
  );

  const done = (
    <View style={styles.doneContent}>
      <View style={[styles.doneBadge, { backgroundColor: buying ? colors.upSoft : colors.downSoft }]}>
        <Icon source="check-bold" size={34} color={sideColor} />
      </View>
      <Text variant="headlineSmall" style={styles.bold}>
        {outcome?.title}
      </Text>
      <Text variant="bodyMedium" style={[styles.doneBody, { color: colors.muted }]}>
        {outcome?.body}
      </Text>
    </View>
  );

  const footer =
    step === 'form' ? (
      <Button
        mode="contained"
        onPress={() => {
          Keyboard.dismiss();
          setError(null);
          setStep('review');
        }}
        disabled={!ready}
        buttonColor={sideColor}
        textColor="#ffffff"
        contentStyle={styles.submit}
        style={styles.submitButton}>
        {ready ? `Review ${verb.toLowerCase()} · ${orderSize} ${base}` : `${verb} ${base}`}
      </Button>
    ) : step === 'review' ? (
      <View style={styles.footerRow}>
        <Button mode="outlined" onPress={() => setStep('form')} disabled={busy} contentStyle={styles.submit} style={[styles.submitButton, styles.back]}>
          Back
        </Button>
        <Button
          mode="contained"
          onPress={type === 'market' ? executeMarket : placeLimit}
          loading={busy}
          disabled={busy || !ready}
          buttonColor={sideColor}
          textColor="#ffffff"
          contentStyle={styles.submit}
          style={[styles.submitButton, styles.flex]}>
          {busy ? 'Confirming on chain…' : `Confirm ${verb.toLowerCase()}`}
        </Button>
      </View>
    ) : (
      <Button mode="contained" onPress={close} contentStyle={styles.submit} style={styles.submitButton}>
        Done
      </Button>
    );

  return (
    <Modal visible={visible} animationType="none" presentationStyle="fullScreen" onRequestClose={busy ? undefined : close}>
      <View style={[styles.screen, { backgroundColor: theme.colors.background, paddingTop: insets.top }]}>
        {header}
        {step === 'form' ? (
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.content}>
            <Pressable onPress={Keyboard.dismiss} accessible={false} style={styles.gap}>
              {segmented}
              <View style={styles.columns}>
                {form}
                {miniBook}
              </View>
              {summary}
              {noticeBox}
              {type === 'market' && result && !result.complete && (
                <Button compact mode="text" icon="book-plus-outline" onPress={() => setType('limit')} style={styles.switch}>
                  Place a limit order instead
                </Button>
              )}
            </Pressable>
          </ScrollView>
        ) : step === 'review' ? (
          review
        ) : (
          done
        )}
        <View style={[styles.footer, { borderTopColor: colors.line, paddingBottom: Math.max(insets.bottom, 12) }]}>{footer}</View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 4, paddingBottom: 6, borderBottomWidth: StyleSheet.hairlineWidth },
  headerButton: { width: 44, margin: 0 },
  headerTitle: { flex: 1, alignItems: 'center' },
  headerTicker: { flexDirection: 'row', gap: 8, marginTop: 1 },
  content: { padding: 14 },
  gap: { gap: 12 },
  caps: { textTransform: 'uppercase', letterSpacing: 0.8 },
  bold: { fontWeight: '700' },
  flex: { flex: 1, minWidth: 0 },
  valueText: { flexShrink: 1, textAlign: 'right', marginLeft: 12 },
  sideTabs: { flexDirection: 'row', borderRadius: 8, padding: 3 },
  sideTab: { flex: 1, alignItems: 'center', paddingVertical: 9, borderRadius: 6 },
  columns: { flexDirection: 'row', gap: 12, alignItems: 'flex-start' },
  form: { flex: 1.45, minWidth: 0, gap: 8 },
  typeTabs: { flexDirection: 'row', gap: 18, borderBottomWidth: StyleSheet.hairlineWidth },
  typeTab: { paddingVertical: 7, borderBottomWidth: 2, borderBottomColor: 'transparent', marginBottom: -StyleSheet.hairlineWidth },
  available: { flexDirection: 'row', justifyContent: 'space-between', gap: 6 },
  refs: { flexDirection: 'row', gap: 12, justifyContent: 'flex-end', marginTop: 4 },
  marketPrice: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 4, paddingHorizontal: 12, paddingVertical: 6, gap: 1 },
  fieldLabel: { marginBottom: 4 },
  shares: { flexDirection: 'row', gap: 5 },
  share: { flex: 1, alignItems: 'center', paddingVertical: 6, borderRadius: 6, borderWidth: StyleSheet.hairlineWidth },
  book: { flex: 1, minWidth: 0, borderWidth: StyleSheet.hairlineWidth, borderRadius: 8, paddingVertical: 6 },
  bookHead: { flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: 8, paddingBottom: 4 },
  bookSide: { gap: 1 },
  level: { height: 20, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 8 },
  levelBar: { position: 'absolute', right: 0, top: 1, bottom: 1 },
  levelPrice: { fontWeight: '600' },
  levelSize: { marginLeft: 4 },
  mid: { borderTopWidth: StyleSheet.hairlineWidth, borderBottomWidth: StyleSheet.hairlineWidth, paddingVertical: 6, paddingHorizontal: 8, marginVertical: 4 },
  bookHint: { textAlign: 'center', marginTop: 6, fontSize: 10 },
  summary: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 4 },
  summaryTitle: { paddingTop: 8, paddingBottom: 2 },
  placeholder: { paddingVertical: 10 },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  notice: { flexDirection: 'row', gap: 8, alignItems: 'flex-start', borderRadius: 8, padding: 10 },
  switch: { alignSelf: 'flex-start' },
  reviewContent: { padding: 16, gap: 14 },
  reviewHero: { alignItems: 'center', gap: 6, paddingVertical: 10 },
  reviewBadge: { width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center', marginBottom: 4 },
  doneContent: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 10, paddingHorizontal: 28 },
  doneBadge: { width: 72, height: 72, borderRadius: 36, alignItems: 'center', justifyContent: 'center', marginBottom: 6 },
  doneBody: { textAlign: 'center' },
  footer: { borderTopWidth: StyleSheet.hairlineWidth, paddingHorizontal: 14, paddingTop: 12 },
  footerRow: { flexDirection: 'row', gap: 10 },
  back: { minWidth: 100 },
  submitButton: { borderRadius: 8 },
  submit: { height: 48 },
  footnote: { textAlign: 'center' },
});
