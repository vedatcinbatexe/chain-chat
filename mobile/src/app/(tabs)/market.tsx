import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Alert, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { ActivityIndicator, Button, Icon, Menu, Text, useTheme } from 'react-native-paper';

import { useMarketPairs, useOrderBook, useTrades, type BookEntry } from '@/api/market';
import { useSystemInfo } from '@/api/system';
import { cancelSwapOrder } from '@/chain/swapDesk';
import { EmptyState } from '@/components/EmptyState';
import { allPairs, asksTopDown, cumulative, formatCompact, formatPrice, formatUnitsShort, pairStats, spread } from '@/market/book';
import { NUMERIC, useMarketColors } from '@/market/colors';
import { PriceChart } from '@/market/PriceChart';
import { TradeSheet } from '@/market/TradeSheet';
import { ASSET_ICONS, assetColor } from '@/theme/palette';
import { useWalletStore } from '@/wallet/walletStore';

/** Price levels shown on each side of the book. */
const BOOK_DEPTH = 8;
const TRADES_SHOWN = 20;

type Panel = 'book' | 'trades' | 'orders';

const clock = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const shortDate = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

/**
 * The market (SDD §6.11), laid out like an exchange terminal: a ticker with the pair's 24 h numbers, a price chart,
 * then the order book (asks over bids around the spread), the latest trades and the user's own open orders. The
 * Buy and Sell bar opens the order ticket: a market order is matched against the book by the server's matching
 * engine and settled in one transaction; a limit order rests on the book at the user's price.
 */
export default function MarketScreen() {
  const theme = useTheme();
  const colors = useMarketColors();
  const queryClient = useQueryClient();
  const system = useSystemInfo();
  const me = useWalletStore((state) => state.address);
  const stats = useMarketPairs();
  const [chosen, setChosen] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [ticket, setTicket] = useState<{ side: 'buy' | 'sell'; type: 'market' | 'limit' } | null>(null);
  const [panel, setPanel] = useState<Panel>('book');
  const [refreshing, setRefreshing] = useState(false);

  // Every pair the deployed assets can form; the ones with activity first.
  const statOf = (key: string) => stats.data?.find((s) => `${s.base}/${s.quote}` === key);
  const activity = (key: string) => (statOf(key)?.openOrders ?? 0) + (statOf(key)?.trades ?? 0);
  const pairs = allPairs((system.data?.assets ?? []).map((a) => a.symbol))
    .map((p) => ({ ...p, key: `${p.base}/${p.quote}` }))
    .sort((a, b) => activity(b.key) - activity(a.key));
  const pair = pairs.find((p) => p.key === chosen) ?? pairs[0];

  const book = useOrderBook(pair?.base ?? null, pair?.quote ?? null);
  const trades = useTrades(pair?.base ?? null, pair?.quote ?? null);

  const onRefresh = async () => {
    setRefreshing(true);
    await queryClient.invalidateQueries({ queryKey: ['market'] });
    setRefreshing(false);
  };

  if (system.isPending || stats.isPending) return <ActivityIndicator style={styles.loader} />;
  if (!pair || !system.data?.contracts.SwapDesk) {
    return <EmptyState icon="chart-line" title="No market" description="The swap contract or the tokens are not deployed on this network." />;
  }

  const isMine = (address: string) => !!me && address.toLowerCase() === me.toLowerCase();
  const allAsks = book.data?.asks ?? [];
  const allBids = book.data?.bids ?? [];
  const bestAsks = [...allAsks].sort((a, b) => a.price - b.price).slice(0, BOOK_DEPTH);
  const bestBids = [...allBids].sort((a, b) => b.price - a.price).slice(0, BOOK_DEPTH);
  const askTotals = cumulative(bestAsks.map((a) => a.baseRemaining));
  const bidTotals = cumulative(bestBids.map((b) => b.baseRemaining));
  const maxTotal = Math.max(askTotals[askTotals.length - 1] ?? 0, bidTotals[bidTotals.length - 1] ?? 0);
  const gap = spread(allAsks, allBids);
  const gapAbs = bestAsks.length && bestBids.length ? bestAsks[0].price - bestBids[0].price : null;
  const mine = [...allAsks, ...allBids].filter((o) => isMine(o.maker)).sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));

  const ticker = pairStats(trades.data ?? [], trades.dataUpdatedAt);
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
      <Pressable key={entry.orderId} onPress={own ? () => cancelOwn(entry) : undefined} disabled={!own} style={styles.bookRow} accessibilityHint={own ? 'Your order: tap to cancel it' : undefined}>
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
      <ScrollView contentContainerStyle={styles.content} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}>
        {/* Ticker */}
        <View style={panelStyle}>
          <View style={styles.tickerTop}>
            <Menu
              visible={menuOpen}
              onDismiss={() => setMenuOpen(false)}
              anchor={
                <Pressable onPress={() => setMenuOpen(true)} style={styles.pairButton} accessibilityLabel="Choose a trading pair">
                  <View style={styles.icons}>
                    <View style={[styles.assetIcon, { backgroundColor: assetColor(pair.base) }]}>
                      <Icon source={ASSET_ICONS[pair.base] ?? 'circle-outline'} size={14} color="#ffffff" />
                    </View>
                    <View style={[styles.assetIcon, styles.assetIconBack, { backgroundColor: assetColor(pair.quote), borderColor: colors.panel }]}>
                      <Icon source={ASSET_ICONS[pair.quote] ?? 'circle-outline'} size={14} color="#ffffff" />
                    </View>
                  </View>
                  <Text variant="titleMedium" style={styles.bold}>
                    {pair.base}
                    <Text style={{ color: colors.muted }}>/{pair.quote}</Text>
                  </Text>
                  <Icon source="chevron-down" size={18} color={colors.muted} />
                </Pressable>
              }>
              {pairs.map((p) => {
                const s = statOf(p.key);
                return (
                  <Menu.Item
                    key={p.key}
                    leadingIcon={p.key === pair.key ? 'check' : ASSET_ICONS[p.base] ?? 'circle-outline'}
                    title={`${p.key}${s ? `  ·  ${s.lastPrice ? `${formatPrice(s.lastPrice)} · ` : ''}${s.openOrders} open` : ''}`}
                    titleStyle={NUMERIC}
                    onPress={() => {
                      setChosen(p.key);
                      setPanel('book');
                      setMenuOpen(false);
                    }}
                  />
                );
              })}
            </Menu>
            <Button compact mode="outlined" icon="plus" onPress={() => setTicket({ side: 'buy', type: 'limit' })} style={styles.limitButton} labelStyle={styles.limitLabel}>
              Limit order
            </Button>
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
          <Text variant="labelSmall" style={{ color: colors.muted }}>
            {ticker.last !== null ? `Last trade price · 1 ${pair.base}` : `No trades in ${pair.key} yet`}
          </Text>

          <View style={[styles.stats, { borderTopColor: colors.line }]}>
            {stat('24h High', ticker.high !== null ? formatPrice(ticker.high) : '—')}
            {stat('24h Low', ticker.low !== null ? formatPrice(ticker.low) : '—')}
            {stat(`24h Vol (${pair.base})`, ticker.volume > 0 ? formatCompact(ticker.volume) : '—')}
            {stat('Spread', gap !== null ? `${(gap * 100).toFixed(2)}%` : '—')}
          </View>
        </View>

        {/* Chart */}
        <View style={panelStyle}>
          <PriceChart trades={trades.data ?? []} asOf={trades.dataUpdatedAt} />
        </View>

        {/* Book, trades, own orders */}
        <View style={panelStyle}>
          <View style={[styles.tabs, { borderBottomColor: colors.line }]}>
            {(
              [
                ['book', 'Order book'],
                ['trades', 'Trades'],
                ['orders', `Open orders${mine.length ? ` (${mine.length})` : ''}`],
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
              {head([`Price (${pair.quote})`, `Amount (${pair.base})`, `Total (${pair.base})`])}
              {bestAsks.length === 0 ? (
                <Text variant="bodySmall" style={[styles.emptyRow, { color: colors.muted }]}>
                  No asks — nobody is selling {pair.base}.
                </Text>
              ) : (
                asksTopDown(bestAsks.map((a, i) => ({ ...a, total: askTotals[i] }))).map((a) => bookRow(a, a.total))
              )}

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

              {bestBids.length === 0 ? (
                <Text variant="bodySmall" style={[styles.emptyRow, { color: colors.muted }]}>
                  No bids — nobody is buying {pair.base}.
                </Text>
              ) : (
                bestBids.map((b, i) => bookRow(b, bidTotals[i]))
              )}
              {mine.length > 0 && (
                <View style={styles.legend}>
                  <View style={[styles.ownDot, { backgroundColor: theme.colors.primary }]} />
                  <Text variant="labelSmall" style={{ color: colors.muted }}>
                    Your orders — tap one to cancel it
                  </Text>
                </View>
              )}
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
        key={`${pair.key}-${ticket?.side}-${ticket?.type}`}
        visible={ticket !== null}
        initialSide={ticket?.side ?? 'buy'}
        initialType={ticket?.type ?? 'market'}
        base={pair.base}
        quote={pair.quote}
        onDismiss={() => setTicket(null)}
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
  icons: { flexDirection: 'row', width: 38 },
  assetIcon: { width: 24, height: 24, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  assetIconBack: { marginLeft: -10, borderWidth: 2, width: 26, height: 26, borderRadius: 13 },
  limitButton: { borderRadius: 8 },
  limitLabel: { marginVertical: 5, marginHorizontal: 10, fontSize: 12 },
  priceLine: { flexDirection: 'row', alignItems: 'baseline', gap: 6, marginTop: 6 },
  changePill: { borderRadius: 4, paddingHorizontal: 6, paddingVertical: 2, marginLeft: 4, alignSelf: 'center' },
  stats: { flexDirection: 'row', marginTop: 10, paddingTop: 10, borderTopWidth: StyleSheet.hairlineWidth, gap: 8 },
  stat: { flex: 1, minWidth: 0, gap: 2 },

  tabs: { flexDirection: 'row', gap: 18, borderBottomWidth: StyleSheet.hairlineWidth, marginBottom: 6 },
  tab: { paddingVertical: 8, borderBottomWidth: 2, borderBottomColor: 'transparent', marginBottom: -StyleSheet.hairlineWidth },
  headRow: { flexDirection: 'row', paddingVertical: 4 },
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
