import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Keyboard, Pressable, StyleSheet, View } from 'react-native';
import { Button, Icon, IconButton, Modal, Portal, Text, TextInput, useTheme } from 'react-native-paper';
import { formatUnits, zeroAddress } from 'viem';

import { fetchMarketQuote, useOrderBook } from '@/api/market';
import { useSystemInfo } from '@/api/system';
import { GAS_RESERVE_WEI, parseAmountInput } from '@/chain/assets';
import { createSwapOrder, fillSwapOrders } from '@/chain/swapDesk';
import { useBalances } from '@/chain/useBalances';
import { notify } from '@/notifications/store';
import { useWalletStore } from '@/wallet/walletStore';
import { formatPrice, formatUnitsShort, shareOf } from './book';
import { NUMERIC, useMarketColors } from './colors';

/** How long a limit order stays on the book. */
const LIMIT_ORDER_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;
const ONE = 10n ** 18n;
const SHARES = [25, 50, 75, 100];

/** When a limit order placed now expires (ms since epoch). Called from the press handler, never during render. */
function limitOrderExpiry(): number {
  return Date.now() + LIMIT_ORDER_LIFETIME_MS;
}

type Side = 'buy' | 'sell';
type OrderType = 'market' | 'limit';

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
 * The order ticket. Two order types:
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
  const queryClient = useQueryClient();
  const system = useSystemInfo();
  const me = useWalletStore((state) => state.address);
  const balances = useBalances(me);
  const book = useOrderBook(visible ? base : null, quote);
  const [side, setSide] = useState<Side>(initialSide);
  const [type, setType] = useState<OrderType>(initialType);
  const [text, setText] = useState('');
  const [priceText, setPriceText] = useState(initialPrice);
  const [debounced, setDebounced] = useState('');
  const [debouncedPrice, setDebouncedPrice] = useState(initialPrice);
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

  const bestAsk = book.data?.asks.length ? Math.min(...book.data.asks.map((a) => a.price)) : null;
  const bestBid = book.data?.bids.length ? Math.max(...book.data.bids.map((b) => b.price)) : null;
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

  // The most base the user can trade: their base when selling; their quote at the limit price when buying.
  const maxBase = !buying ? spendableOf(base) : type === 'limit' && limitPrice ? (spendableOf(quote) * ONE) / limitPrice : null;

  const reset = () => {
    setText('');
    setPriceText('');
    setDebounced('');
    setDebouncedPrice('');
    setError(null);
  };
  const close = () => {
    reset();
    setType(initialType);
    onDismiss();
  };
  const refresh = () => Promise.all(['market', 'balances', 'activity'].map((key) => queryClient.invalidateQueries({ queryKey: [key] })));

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
      notify({ kind: 'funds', title: buying ? `Bought ${base}` : `Sold ${base}`, body: `You received ${formatUnitsShort(marketReceive)} ${receiveAsset} for ${formatUnitsShort(marketPay)} ${payAsset}.`, route: '/market' });
      await refresh();
      close();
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
        await createSwapOrder(system.data!, buying ? quoteLeg : baseLeg, buying ? baseLeg : quoteLeg, limitOrderExpiry());
      }
      const parts = [
        filled ? `${buying ? 'Bought' : 'Sold'} ${formatUnitsShort(filledBase)} ${base} for ${formatUnitsShort(buying ? fillPay : fillReceive)} ${quote}.` : null,
        rests ? `${buying ? 'Buy' : 'Sell'} ${formatUnitsShort(restBase)} ${base} @ ${priceText.trim()} ${quote} is on the book.` : null,
      ];
      notify({ kind: 'funds', title: filled ? (buying ? `Bought ${base}` : `Sold ${base}`) : 'Order placed', body: parts.filter(Boolean).join(' '), route: '/market' });
      await refresh();
      close();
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
      <Text variant={strong ? 'titleSmall' : 'bodyMedium'} style={[NUMERIC, strong && styles.bold, valueColor ? { color: valueColor } : null]}>
        {value}
      </Text>
    </View>
  );

  const buttonLabel = busy
    ? 'Confirming on the blockchain…'
    : type === 'market'
      ? result && result.legs.length > 0
        ? `${buying ? 'Buy' : 'Sell'} ${formatUnitsShort(result.baseAmount)} ${base}`
        : `${buying ? 'Buy' : 'Sell'} ${base}`
      : limitReady && crosses
        ? `${buying ? 'Buy' : 'Sell'} ${formatUnitsShort(limitAmount!)} ${base} · limit ${formatPrice(priceNumber)}`
        : limitReady
          ? `Place ${buying ? 'buy' : 'sell'} order · ${formatUnitsShort(limitAmount!)} ${base}`
          : `Place ${buying ? 'buy' : 'sell'} order`;

  return (
    <Portal>
      <Modal visible={visible} onDismiss={busy ? undefined : close} style={styles.top} contentContainerStyle={[styles.sheet, { backgroundColor: theme.colors.surface, borderColor: colors.line }]}>
        <Pressable style={styles.content} onPress={Keyboard.dismiss} accessible={false}>
          {/* Header */}
          <View style={styles.header}>
            <View>
              <Text variant="labelSmall" style={[styles.caps, { color: colors.muted }]}>
                Order ticket
              </Text>
              <Text variant="titleMedium" style={styles.bold}>
                {base}
                <Text style={{ color: colors.muted }}> / {quote}</Text>
              </Text>
            </View>
            <IconButton icon="close" size={20} onPress={close} disabled={busy} accessibilityLabel="Close" style={styles.close} />
          </View>

          {/* Side */}
          <View style={[styles.sideTabs, { backgroundColor: theme.colors.surfaceVariant }]}>
            {(['buy', 'sell'] as const).map((s) => {
              const active = side === s;
              return (
                <Pressable key={s} onPress={() => setSide(s)} style={[styles.sideTab, active && { backgroundColor: s === 'buy' ? colors.up : colors.down }]} accessibilityRole="tab" accessibilityState={{ selected: active }}>
                  <Text variant="labelLarge" style={[styles.bold, { color: active ? '#ffffff' : colors.muted }]}>
                    {s === 'buy' ? 'Buy' : 'Sell'}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {/* Order type */}
          <View style={[styles.typeTabs, { borderBottomColor: colors.line }]}>
            {(['market', 'limit'] as const).map((t) => {
              const active = type === t;
              return (
                <Pressable key={t} onPress={() => setType(t)} style={[styles.typeTab, active && { borderBottomColor: theme.colors.onSurface }]} accessibilityRole="tab" accessibilityState={{ selected: active }}>
                  <Text variant="labelLarge" style={{ color: active ? theme.colors.onSurface : colors.muted, fontWeight: active ? '700' : '500' }}>
                    {t === 'market' ? 'Market' : 'Limit'}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <View style={styles.available}>
            <Text variant="bodySmall" style={{ color: colors.muted }}>
              Available
            </Text>
            <Text variant="bodySmall" style={[NUMERIC, styles.bold]}>
              {formatUnitsShort(spendable)} {payAsset}
            </Text>
          </View>

          {type === 'limit' && (
            <View>
              <TextInput
                mode="outlined"
                dense
                label={`Price (${quote} per ${base})`}
                keyboardType="decimal-pad"
                value={priceText}
                onChangeText={setPriceText}
                right={<TextInput.Affix text={quote} />}
                style={NUMERIC}
              />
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
          )}

          <TextInput mode="outlined" dense label={`Amount (${base})`} keyboardType="decimal-pad" value={text} onChangeText={setText} right={<TextInput.Affix text={base} />} style={NUMERIC} />

          {maxBase !== null && maxBase > 0n && (
            <View style={styles.shares}>
              {SHARES.map((share) => (
                <Pressable key={share} onPress={() => setText(formatUnits(shareOf(maxBase, share), 18))} style={[styles.share, { borderColor: colors.line }]} accessibilityRole="button">
                  <Text variant="labelMedium" style={[NUMERIC, { color: colors.muted }]}>
                    {share === 100 ? 'Max' : `${share}%`}
                  </Text>
                </Pressable>
              ))}
            </View>
          )}

          {/* Summary */}
          <View style={[styles.summary, { borderColor: colors.line }]}>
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
                  <View style={styles.fills}>
                    {result.legs.map((leg) => (
                      <View key={leg.orderId} style={styles.fill}>
                        <Text variant="labelSmall" style={[NUMERIC, styles.fillId, { color: colors.muted }]}>
                          #{leg.orderId}
                        </Text>
                        <Text variant="labelSmall" style={[styles.flex, { color: colors.muted }]} numberOfLines={1}>
                          {leg.makerUsername ? `@${leg.makerUsername}` : `${leg.maker.slice(0, 6)}…`}
                        </Text>
                        <Text variant="labelSmall" style={[NUMERIC, { color: buying ? colors.down : colors.up }]}>
                          {formatPrice(leg.price)}
                        </Text>
                        <Text variant="labelSmall" style={[NUMERIC, styles.fillAmount]}>
                          {formatUnitsShort(buying ? leg.sellAmount : leg.pay)} {base}
                        </Text>
                      </View>
                    ))}
                  </View>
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
                {row('Expires', 'in 7 days · cancel any time')}
              </>
            )}
          </View>

          {(notice || error) && (
            <View style={[styles.notice, { backgroundColor: (error || notice?.tone === 'error' ? colors.downSoft : theme.colors.surfaceVariant) }]}>
              <Icon source={error || notice?.tone === 'error' ? 'alert-circle-outline' : 'information-outline'} size={16} color={error || notice?.tone === 'error' ? colors.down : colors.muted} />
              <Text variant="bodySmall" style={[styles.flex, { color: error || notice?.tone === 'error' ? colors.down : theme.colors.onSurfaceVariant }]}>
                {error ?? notice?.text}
              </Text>
            </View>
          )}
          {type === 'market' && result && !result.complete && (
            <Button compact mode="text" icon="book-plus-outline" onPress={() => setType('limit')} style={styles.switch}>
              Place a limit order instead
            </Button>
          )}

          <Button
            mode="contained"
            onPress={type === 'market' ? executeMarket : placeLimit}
            loading={busy}
            disabled={busy || (type === 'market' ? !marketReady : !limitReady)}
            buttonColor={sideColor}
            textColor="#ffffff"
            contentStyle={styles.submit}
            style={styles.submitButton}>
            {buttonLabel}
          </Button>
          <Text variant="labelSmall" style={[styles.footnote, { color: colors.muted }]}>
            {type === 'market' ? 'Settles in one transaction and never costs more than the total shown.' : 'Your funds stay in the SwapDesk contract until the order fills or you cancel it.'}
          </Text>
        </Pressable>
      </Modal>
    </Portal>
  );
}

const styles = StyleSheet.create({
  top: { justifyContent: 'flex-start', paddingTop: 56 },
  sheet: { marginHorizontal: 14, borderRadius: 14, borderWidth: StyleSheet.hairlineWidth },
  content: { padding: 16, gap: 10 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  close: { margin: -6 },
  caps: { textTransform: 'uppercase', letterSpacing: 0.8 },
  bold: { fontWeight: '700' },
  flex: { flex: 1, minWidth: 0 },
  sideTabs: { flexDirection: 'row', borderRadius: 8, padding: 3 },
  sideTab: { flex: 1, alignItems: 'center', paddingVertical: 8, borderRadius: 6 },
  typeTabs: { flexDirection: 'row', gap: 18, borderBottomWidth: StyleSheet.hairlineWidth },
  typeTab: { paddingVertical: 8, borderBottomWidth: 2, borderBottomColor: 'transparent', marginBottom: -StyleSheet.hairlineWidth },
  available: { flexDirection: 'row', justifyContent: 'space-between' },
  refs: { flexDirection: 'row', gap: 14, justifyContent: 'flex-end', marginTop: 4 },
  shares: { flexDirection: 'row', gap: 6 },
  share: { flex: 1, alignItems: 'center', paddingVertical: 6, borderRadius: 6, borderWidth: StyleSheet.hairlineWidth },
  summary: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 4 },
  placeholder: { paddingVertical: 10 },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', paddingVertical: 7, borderBottomWidth: StyleSheet.hairlineWidth },
  fills: { paddingVertical: 6, gap: 3 },
  fill: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  fillId: { width: 34 },
  fillAmount: { minWidth: 92, textAlign: 'right' },
  notice: { flexDirection: 'row', gap: 8, alignItems: 'flex-start', borderRadius: 8, padding: 10 },
  switch: { alignSelf: 'flex-start' },
  submitButton: { borderRadius: 8 },
  submit: { height: 46 },
  footnote: { textAlign: 'center' },
});
