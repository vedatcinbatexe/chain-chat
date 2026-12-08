import { useQueryClient } from '@tanstack/react-query';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { Alert, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { ActivityIndicator, Button, Icon, Text, useTheme } from 'react-native-paper';

import { useCandles, useMarketPairs, useOrderBook, useTrades, type BookEntry } from '@/api/market';
import { useSystemInfo } from '@/api/system';
import { formatUnitPrice, useValuation } from '@/chain/fiat';
import { cancelSwapOrder } from '@/chain/swapDesk';
import { EmptyState } from '@/components/EmptyState';
import { allPairs, asksTopDown, candleStats, cumulative, formatCompact, formatPrice, formatUnitsShort, spread } from '@/market/book';
import { NUMERIC, useMarketColors } from '@/market/colors';
import { PairIcons, PairPicker } from '@/market/PairPicker';
import { PriceChart } from '@/market/PriceChart';
import { TradeHistory } from '@/market/TradeHistory';
import { TradeSheet } from '@/market/TradeSheet';
import { useWalletStore } from '@/wallet/walletStore';

/** Price levels shown on each side of the book; twice as many when only one side is shown. */
const BOOK_DEPTH = 8;
const TRADES_SHOWN = 20;

type Panel = 'book' | 'trades' | 'orders' | 'history';
type BookView = 'both' | 'bids' | 'asks';
type Ticket = { side: 'buy' | 'sell'; type: 'market' | 'limit'; price?: string };

const clock = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const shortDate = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

/**
 * One market (SDD §6.11), opened from the markets list and laid out like an exchange terminal: a ticker with the pair's 24 h numbers, a price chart,
 * then the order book (asks over bids around the spread), the latest trades and the user's own open orders. The
 * Buy and Sell bar opens the order ticket: a market order is matched against the book by the server's matching
 * engine and settled in one transaction; a limit order rests on the book at the user's price. Tapping a price in the
 * book opens a limit order at it, and History lists the user's own fills.
 */
export default function MarketDetailScreen() {
  const theme = useTheme();
  const colors = useMarketColors();
  const queryClient = useQueryClient();
  const system = useSystemInfo();
  const me = useWalletStore((state) => state.address);
  const stats = useMarketPairs();
  const router = useRouter();
  // The pair comes from the route: /market/ETH-USD.
  const { pair: param } = useLocalSearchParams<{ pair: string }>();
  const chosen = param?.replace('-', '/').toUpperCase() ?? null;
  const [pickerOpen, setPickerOpen] = useState(false);
  const [ticket, setTicket] = useState<Ticket | null>(null);
  const [panel, setPanel] = useState<Panel>('book');
  const [bookView, setBookView] = useState<BookView>('both');
  const valuation = useValuation();
  const [refreshing, setRefreshing] = useState(false);

  // Every pair the deployed assets can form; the ones with activity first.
  const statOf = (key: string) => stats.data?.find((s) => `${s.base}/${s.quote}` === key);
  const activity = (key: string) => (statOf(key)?.openOrders ?? 0) + (statOf(key)?.trades ?? 0);
  const pairs = allPairs((system.data?.assets ?? []).map((a) => a.symbol))
    .map((p) => ({ ...p, key: `${p.base}/${p.quote}` }))
    .sort((a, b) => activity(b.key) - activity(a.key));
  const pair = pairs.find((p) => p.key === chosen);

  const book = useOrderBook(pair?.base ?? null, pair?.quote ?? null);
  const trades = useTrades(pair?.base ?? null, pair?.quote ?? null);
  // The ticker's 24 h figures, from the server's half-hour candles (the trade list only holds the latest fills).
  const day = useCandles(pair?.base ?? null, pair?.quote ?? null, '30m', 48);

  const onRefresh = async () => {
    setRefreshing(true);
    await queryClient.invalidateQueries({ queryKey: ['market'] });
    setRefreshing(false);
  };

  if (system.isPending || stats.isPending) return <ActivityIndicator style={styles.loader} />;
  if (!system.data?.contracts.SwapDesk) {
    return <EmptyState icon="chart-line" title="No market" description="The swap contract or the tokens are not deployed on this network." />;
  }
  if (!pair) return <EmptyState icon="chart-line" title="Unknown market" description={`There is no ${chosen ?? ''} market on this network.`} />;

  const isMine = (address: string) => !!me && address.toLowerCase() === me.toLowerCase();
  const allAsks = book.data?.asks ?? [];
  const allBids = book.data?.bids ?? [];
  const depth = bookView === 'both' ? BOOK_DEPTH : BOOK_DEPTH * 2;
  const bestAsks = bookView === 'bids' ? [] : [...allAsks].sort((a, b) => a.price - b.price).slice(0, depth);
  const bestBids = bookView === 'asks' ? [] : [...allBids].sort((a, b) => b.price - a.price).slice(0, depth);
  const askTotals = cumulative(bestAsks.map((a) => a.baseRemaining));
  const bidTotals = cumulative(bestBids.map((b) => b.baseRemaining));
  const maxTotal = Math.max(askTotals[askTotals.length - 1] ?? 0, bidTotals[bidTotals.length - 1] ?? 0);
  const gap = spread(allAsks, allBids);
  const topAsk = allAsks.length ? Math.min(...allAsks.map((a) => a.price)) : null;
  const topBid = allBids.length ? Math.max(...allBids.map((b) => b.price)) : null;
  const gapAbs = topAsk !== null && topBid !== null ? topAsk - topBid : null;
  // Buy/sell pressure: base on all bids against base on all asks.
  const sumOf = (entries: BookEntry[]) => entries.reduce((sum, e) => sum + Number(BigInt(e.baseRemaining)) / 1e18, 0);
  const bidDepth = sumOf(allBids);
  const askDepth = sumOf(allAsks);
  const bidShare = bidDepth + askDepth > 0 ? bidDepth / (bidDepth + askDepth) : null;
  const mine = [...allAsks, ...allBids].filter((o) => isMine(o.maker)).sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));

  const ticker = candleStats(day.data ?? [], trades.data?.[0]?.price ?? null);
  const fiatOfQuote = valuation.prices[pair.quote];
  const fiatPrice = ticker.last !== null && fiatOfQuote ? ticker.last * fiatOfQuote : null;
  // The quote already is the chosen currency when the fiat price equals the pair price.
  const showFiat = fiatPrice !== null && pair.quote !== valuation.currency;
  // The book and trades refresh every few seconds and on every MarketChanged event; a failed refresh means stale data.
  const live = book.isSuccess && !book.isError && !trades.isError;
  const changeColor = ticker.change === null ? theme.colors.onSurface : ticker.change >= 0 ? colors.up : colors.down;

  const cancelOwn = (entry: BookEntry) =>
    Alert.alert(`Cancel order #${entry.orderId}?`, `${entry.side === 'ask' ? 'Sell' : 'Buy'} ${formatUnitsShort(entry.baseRemaining)} ${pair.base} @ ${formatPrice(entry.price)} ${pair.quote}. What is left is unlocked and returned to your wallet.`, [
      { text: 'Keep', style: 'cancel' },
      {
        text: 'Cancel order',
        style: 'destructive',
        onPress: async () => {
          try {
            await cancelSwapOrder(system.data!, BigInt(entry.orderId));
            await Promise.all(['market', 'balances'].map((key) => queryClient.invalidateQueries({ queryKey: [key] })));
          } catch (e) {
            console.warn('Cancelling the order failed', e);
            Alert.alert('Not cancelled', 'The order could not be cancelled. Please try again.');
          }
        },
      },
    ]);

  const bookRow = (entry: BookEntry, total: number) => {
    const ask = entry.side === 'ask';
    const own = isMine(entry.maker);
    return (
      <Pressable
        key={entry.orderId}
        onPress={own ? () => cancelOwn(entry) : () => setTicket({ side: ask ? 'buy' : 'sell', type: 'limit', price: String(entry.price) })}
        style={styles.bookRow}
        accessibilityHint={own ? 'Your order: tap to cancel it' : `Opens a limit order to ${ask ? 'buy' : 'sell'} at this price`}>
        <View style={[styles.depth, { width: `${maxTotal > 0 ? (total / maxTotal) * 100 : 0}%`, backgroundColor: ask ? colors.downSoft : colors.upSoft }]} />
        <View style={[styles.cell, styles.priceCol]}>
          {own && <View style={[styles.ownDot, { backgroundColor: theme.colors.primary }]} />}
          <Text variant="bodySmall" style={[NUMERIC, styles.semi, { color: ask ? colors.down : colors.up }]} numberOfLines={1}>
            {formatPrice(entry.price)}
          </Text>
        </View>
        <Text variant="bodySmall" style={[NUMERIC, styles.cell, styles.num]} numberOfLines={1}>
          {formatUnitsShort(entry.baseRemaining)}
        </Text>
        <Text variant="bodySmall" style={[NUMERIC, styles.cell, styles.num, { color: colors.muted }]} numberOfLines={1}>
          {formatCompact(total)}
        </Text>
      </Pressable>
    );
  };

  const head = (labels: string[]) => (
    <View style={styles.headRow}>
      {labels.map((label, i) => (
        <Text key={label} variant="labelSmall" style={[styles.cell, i > 0 && styles.num, i === 0 && styles.priceColHead, { color: colors.muted }]} numberOfLines={1}>
          {label}
        </Text>
      ))}
    </View>
  );

  const stat = (label: string, value: string, color?: string) => (
    <View style={styles.stat}>
      <Text variant="labelSmall" style={{ color: colors.muted }}>
        {label}
      </Text>
      <Text variant="labelLarge" style={[NUMERIC, styles.semi, color ? { color } : null]} numberOfLines={1}>
        {value}
      </Text>
    </View>
  );

  const panelStyle = [styles.panel, { backgroundColor: colors.panel, borderColor: colors.line }];

  return (
    <View style={[styles.screen, { backgroundColor: theme.colors.background }]}>
      <Stack.Screen options={{ title: pair.key }} />
      <ScrollView contentContainerStyle={styles.content} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}>
        {/* Ticker */}
        <View style={panelStyle}>
          <View style={styles.tickerTop}>
            <Pressable onPress={() => setPickerOpen(true)} style={styles.pairButton} accessibilityLabel="Choose a market">
              <PairIcons base={pair.base} quote={pair.quote} />
              <Text variant="titleMedium" style={styles.bold}>
                {pair.base}
                <Text style={{ color: colors.muted }}>/{pair.quote}</Text>
              </Text>
              <Icon source="chevron-down" size={18} color={colors.muted} />
            </Pressable>
            <View style={[styles.status, { borderColor: colors.line }]}>
              <View style={[styles.statusDot, { backgroundColor: live ? colors.up : colors.muted }]} />
              <Text variant="labelSmall" style={{ color: colors.muted }}>
                {live ? 'Live' : 'Offline'}
              </Text>
            </View>
          </View>

          <View style={styles.priceLine}>
            <Text variant="headlineMedium" style={[NUMERIC, styles.bold, { color: changeColor }]}>
              {ticker.last !== null ? formatPrice(ticker.last) : '—'}
            </Text>
            <Text variant="bodyMedium" style={{ color: colors.muted }}>
              {pair.quote}
            </Text>
            {ticker.change !== null && (
              <View style={[styles.changePill, { backgroundColor: ticker.change >= 0 ? colors.upSoft : colors.downSoft }]}>
                <Text variant="labelMedium" style={[NUMERIC, styles.bold, { color: changeColor }]}>
                  {ticker.change >= 0 ? '+' : ''}
                  {(ticker.change * 100).toFixed(2)}%
                </Text>
              </View>
            )}
          </View>
          <Text variant="labelSmall" style={[NUMERIC, { color: colors.muted }]}>
            {ticker.last === null ? `No trades in ${pair.key} yet` : showFiat ? `≈ ${formatUnitPrice(fiatPrice!, valuation.currency)} · last trade, 1 ${pair.base}` : `Last trade price · 1 ${pair.base}`}
          </Text>

          <View style={[styles.stats, { borderTopColor: colors.line }]}>
            {stat('24h High', ticker.high !== null ? formatPrice(ticker.high) : '—')}
            {stat('24h Low', ticker.low !== null ? formatPrice(ticker.low) : '—')}
            {stat('24h Trades', ticker.count > 0 ? String(ticker.count) : '—')}
          </View>
          <View style={styles.statsRow}>
            {stat(`24h Vol (${pair.base})`, ticker.volume > 0 ? formatCompact(ticker.volume) : '—')}
            {stat(`24h Vol (${pair.quote})`, ticker.quoteVolume > 0 ? formatCompact(ticker.quoteVolume) : '—')}
            {stat('Spread', gap !== null ? `${(gap * 100).toFixed(2)}%` : '—')}
          </View>
        </View>

        {/* Chart */}
        <View style={panelStyle}>
          <PriceChart base={pair.base} quote={pair.quote} />
        </View>

        {/* Book, trades, own orders */}
        <View style={panelStyle}>
          <View style={[styles.tabs, { borderBottomColor: colors.line }]}>
            {(
              [
                ['book', 'Order book'],
                ['trades', 'Trades'],
                ['orders', `Open${mine.length ? ` (${mine.length})` : ''}`],
                ['history', 'History'],
              ] as const
            ).map(([key, label]) => (
              <Pressable key={key} onPress={() => setPanel(key)} style={[styles.tab, panel === key && { borderBottomColor: theme.colors.onSurface }]} accessibilityRole="tab" accessibilityState={{ selected: panel === key }}>
                <Text variant="labelLarge" style={{ color: panel === key ? theme.colors.onSurface : colors.muted, fontWeight: panel === key ? '700' : '500' }}>
                  {label}
                </Text>
              </Pressable>
            ))}
          </View>

          {panel === 'book' && (
            <>
              <View style={styles.toolbar}>
                {bidShare !== null ? (
                  <View style={styles.pressure}>
                    <Text variant="labelSmall" style={[NUMERIC, styles.semi, { color: colors.up }]}>
                      B {Math.round(bidShare * 100)}%
                    </Text>
                    <View style={[styles.pressureBar, { backgroundColor: colors.down }]}>
                      <View style={[styles.pressureFill, { width: `${bidShare * 100}%`, backgroundColor: colors.up }]} />
                    </View>
                    <Text variant="labelSmall" style={[NUMERIC, styles.semi, { color: colors.down }]}>
                      {100 - Math.round(bidShare * 100)}% S
                    </Text>
                  </View>
                ) : (
                  <View style={styles.flex} />
                )}
                <View style={[styles.views, { borderColor: colors.line }]}>
                  {(
                    [
                      ['both', 'format-list-group'],
                      ['bids', 'arrow-up-bold'],
                      ['asks', 'arrow-down-bold'],
                    ] as const
                  ).map(([view, icon]) => (
                    <Pressable
                      key={view}
                      onPress={() => setBookView(view)}
                      style={[styles.view, bookView === view && { backgroundColor: theme.colors.surfaceVariant }]}
                      accessibilityRole="button"
                      accessibilityLabel={view === 'both' ? 'Show bids and asks' : view === 'bids' ? 'Show bids only' : 'Show asks only'}
                      accessibilityState={{ selected: bookView === view }}>
                      <Icon source={icon} size={14} color={view === 'bids' ? colors.up : view === 'asks' ? colors.down : bookView === view ? theme.colors.onSurface : colors.muted} />
                    </Pressable>
                  ))}
                </View>
              </View>
              {head([`Price (${pair.quote})`, `Amount (${pair.base})`, `Total (${pair.base})`])}
              {bookView !== 'bids' &&
                (bestAsks.length === 0 ? (
                  <Text variant="bodySmall" style={[styles.emptyRow, { color: colors.muted }]}>
                    No asks — nobody is selling {pair.base}.
                  </Text>
                ) : (
                  asksTopDown(bestAsks.map((a, i) => ({ ...a, total: askTotals[i] }))).map((a) => bookRow(a, a.total))
                ))}

              <View style={[styles.mid, { borderColor: colors.line }]}>
                <Text variant="titleMedium" style={[NUMERIC, styles.bold, { color: changeColor }]}>
                  {ticker.last !== null ? formatPrice(ticker.last) : '—'}
                </Text>
                {ticker.change !== null && <Icon source={ticker.change >= 0 ? 'arrow-up' : 'arrow-down'} size={16} color={changeColor} />}
                <View style={styles.flex} />
                <Text variant="labelSmall" style={[NUMERIC, { color: colors.muted }]}>
                  {gapAbs !== null && gap !== null ? `Spread ${formatPrice(gapAbs)} (${(gap * 100).toFixed(2)}%)` : 'Spread —'}
                </Text>
              </View>

              {bookView !== 'asks' &&
                (bestBids.length === 0 ? (
                  <Text variant="bodySmall" style={[styles.emptyRow, { color: colors.muted }]}>
                    No bids — nobody is buying {pair.base}.
                  </Text>
                ) : (
                  bestBids.map((b, i) => bookRow(b, bidTotals[i]))
                ))}
              <View style={styles.legend}>
                <Icon source="gesture-tap" size={13} color={colors.muted} />
                <Text variant="labelSmall" style={[styles.flex, { color: colors.muted }]}>
                  Tap a price to trade at it
                </Text>
                {mine.length > 0 && (
                  <>
                    <View style={[styles.ownDot, { backgroundColor: theme.colors.primary }]} />
                    <Text variant="labelSmall" style={{ color: colors.muted }}>
                      Yours — tap to cancel
                    </Text>
                  </>
                )}
              </View>
            </>
          )}

          {panel === 'trades' && (
            <>
              {head([`Price (${pair.quote})`, `Amount (${pair.base})`, 'Time'])}
              {(trades.data ?? []).length === 0 ? (
                <Text variant="bodySmall" style={[styles.emptyRow, { color: colors.muted }]}>
                  No trades in {pair.key} yet.
                </Text>
              ) : (
                trades.data!.slice(0, TRADES_SHOWN).map((t) => (
                  <View key={`${t.txHash}-${t.orderId}-${t.baseAmount}`} style={styles.bookRow}>
                    <View style={[styles.cell, styles.priceCol]}>
                      {(isMine(t.taker) || isMine(t.maker)) && <View style={[styles.ownDot, { backgroundColor: theme.colors.primary }]} />}
                      <Text variant="bodySmall" style={[NUMERIC, styles.semi, { color: t.side === 'buy' ? colors.up : colors.down }]}>
                        {formatPrice(t.price)}
                      </Text>
                    </View>
                    <Text variant="bodySmall" style={[NUMERIC, styles.cell, styles.num]} numberOfLines={1}>
                      {formatUnitsShort(t.baseAmount)}
                    </Text>
                    <Text variant="bodySmall" style={[NUMERIC, styles.cell, styles.num, { color: colors.muted }]}>
                      {clock(t.filledAt)}
                    </Text>
                  </View>
                ))
              )}
            </>
          )}

          {panel === 'orders' &&
            (mine.length === 0 ? (
              <Text variant="bodySmall" style={[styles.emptyRow, { color: colors.muted }]}>
                You have no open orders in {pair.key}. Limit orders you place appear here.
              </Text>
            ) : (
              mine.map((o) => {
                const ask = o.side === 'ask';
                const original = BigInt(o.baseAmount);
                const filled = original > 0n ? Number(((original - BigInt(o.baseRemaining)) * 10_000n) / original) / 100 : 0;
                return (
                  <View key={o.orderId} style={[styles.order, { borderBottomColor: colors.line }]}>
                    <View style={styles.orderTop}>
                      <Text variant="labelMedium" style={[styles.bold, { color: ask ? colors.down : colors.up }]}>
                        {ask ? 'SELL' : 'BUY'}
                      </Text>
                      <Text variant="labelMedium" style={styles.bold}>
                        {pair.key}
                      </Text>
                      <Text variant="labelSmall" style={[NUMERIC, { color: colors.muted }]}>
                        #{o.orderId} · Limit · expires {shortDate(o.expiresAt)}
                      </Text>
                      <View style={styles.flex} />
                      <Button compact mode="outlined" onPress={() => cancelOwn(o)} labelStyle={styles.limitLabel} style={styles.cancel}>
                        Cancel
                      </Button>
                    </View>
                    <View style={styles.orderGrid}>
                      {stat('Price', `${formatPrice(o.price)}`)}
                      {stat(`Amount (${pair.base})`, formatUnitsShort(o.baseAmount))}
                      {stat('Filled', `${filled.toFixed(filled > 0 && filled < 1 ? 2 : 0)}%`)}
                    </View>
                    <View style={[styles.progress, { backgroundColor: theme.colors.surfaceVariant }]}>
                      <View style={[styles.progressFill, { width: `${filled}%`, backgroundColor: ask ? colors.down : colors.up }]} />
                    </View>
                  </View>
                );
              })
            ))}

          {panel === 'history' && <TradeHistory base={pair.base} quote={pair.quote} />}
        </View>
      </ScrollView>

      {/* Buy / Sell */}
      <View style={[styles.actionBar, { backgroundColor: theme.colors.background, borderTopColor: colors.line }]}>
        <Button mode="contained" buttonColor={colors.up} textColor="#ffffff" style={styles.action} contentStyle={styles.actionContent} labelStyle={styles.actionLabel} onPress={() => setTicket({ side: 'buy', type: 'market' })}>
          Buy {pair.base}
        </Button>
        <Button mode="contained" buttonColor={colors.down} textColor="#ffffff" style={styles.action} contentStyle={styles.actionContent} labelStyle={styles.actionLabel} onPress={() => setTicket({ side: 'sell', type: 'market' })}>
          Sell {pair.base}
        </Button>
      </View>

      <TradeSheet
        key={`${pair.key}-${ticket?.side}-${ticket?.type}-${ticket?.price ?? ''}`}
        visible={ticket !== null}
        initialSide={ticket?.side ?? 'buy'}
        initialType={ticket?.type ?? 'market'}
        initialPrice={ticket?.price}
        base={pair.base}
        quote={pair.quote}
        onDismiss={() => setTicket(null)}
      />
      <PairPicker
        visible={pickerOpen}
        pairs={pairs}
        current={pair.key}
        statOf={statOf}
        onSelect={(key) => {
          router.setParams({ pair: key.replace('/', '-') });
          setPanel('book');
          setPickerOpen(false);
        }}
        onDismiss={() => setPickerOpen(false)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  loader: { marginTop: 48 },
  content: { padding: 12, gap: 10, paddingBottom: 20 },
  panel: { borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, padding: 12, gap: 4 },
  flex: { flex: 1, minWidth: 0 },
  bold: { fontWeight: '700' },
  semi: { fontWeight: '600' },

  tickerTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  pairButton: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 4 },
  status: { flexDirection: 'row', alignItems: 'center', gap: 5, borderWidth: StyleSheet.hairlineWidth, borderRadius: 10, paddingHorizontal: 8, paddingVertical: 3 },
  statusDot: { width: 6, height: 6, borderRadius: 3 },
  limitLabel: { marginVertical: 5, marginHorizontal: 10, fontSize: 12 },
  priceLine: { flexDirection: 'row', alignItems: 'baseline', gap: 6, marginTop: 6 },
  changePill: { borderRadius: 4, paddingHorizontal: 6, paddingVertical: 2, marginLeft: 4, alignSelf: 'center' },
  stats: { flexDirection: 'row', marginTop: 10, paddingTop: 10, borderTopWidth: StyleSheet.hairlineWidth, gap: 8 },
  statsRow: { flexDirection: 'row', marginTop: 8, gap: 8 },
  stat: { flex: 1, minWidth: 0, gap: 2 },

  tabs: { flexDirection: 'row', gap: 16, borderBottomWidth: StyleSheet.hairlineWidth, marginBottom: 6 },
  tab: { paddingVertical: 8, borderBottomWidth: 2, borderBottomColor: 'transparent', marginBottom: -StyleSheet.hairlineWidth },
  headRow: { flexDirection: 'row', paddingVertical: 4 },
  toolbar: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 4 },
  pressure: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 6 },
  pressureBar: { flex: 1, height: 4, borderRadius: 2, overflow: 'hidden' },
  pressureFill: { height: 4 },
  views: { flexDirection: 'row', borderWidth: StyleSheet.hairlineWidth, borderRadius: 6, overflow: 'hidden' },
  view: { paddingHorizontal: 8, paddingVertical: 4 },
  cell: { flex: 1, minWidth: 0 },
  num: { textAlign: 'right' },
  priceCol: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  priceColHead: {},
  bookRow: { flexDirection: 'row', alignItems: 'center', height: 26, overflow: 'hidden' },
  depth: { position: 'absolute', right: 0, top: 1, bottom: 1 },
  ownDot: { width: 5, height: 5, borderRadius: 3 },
  mid: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingVertical: 8, marginVertical: 4, borderTopWidth: StyleSheet.hairlineWidth, borderBottomWidth: StyleSheet.hairlineWidth },
  emptyRow: { paddingVertical: 10, textAlign: 'center' },
  legend: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 8 },

  order: { paddingVertical: 10, gap: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  orderTop: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  orderGrid: { flexDirection: 'row', gap: 8 },
  cancel: { borderRadius: 6 },
  progress: { height: 3, borderRadius: 2, overflow: 'hidden' },
  progressFill: { height: 3 },

  actionBar: { flexDirection: 'row', gap: 10, paddingHorizontal: 12, paddingVertical: 10, borderTopWidth: StyleSheet.hairlineWidth },
  action: { flex: 1, borderRadius: 8 },
  actionContent: { height: 46 },
  actionLabel: { fontSize: 15, fontWeight: '700' },
});
