import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { ActivityIndicator, Icon, Text, useTheme } from 'react-native-paper';

import { useMarketPairs, type MarketPair } from '@/api/market';
import { useSystemInfo } from '@/api/system';
import { formatFiat, formatUnitPrice, useValuation } from '@/chain/fiat';
import { EmptyState } from '@/components/EmptyState';
import { allPairs, formatCompact, formatPrice, QUOTE_PRIORITY } from '@/market/book';
import { NUMERIC, useMarketColors } from '@/market/colors';
import { PairIcons } from '@/market/PairPicker';
import { Sparkline } from '@/market/Sparkline';

type Sort = 'volume' | 'change' | 'price' | 'name';

interface Row {
  key: string;
  base: string;
  quote: string;
  stat: MarketPair | undefined;
  /** 24 h volume in the user's currency, to compare pairs priced in different assets. */
  fiatVolume: number;
}

/**
 * The markets list (SDD §6.11): every pair with its last price, its value in the user's currency, the 24 h change,
 * volume and a 24 h sparkline — plus the day's top gainer, top loser and busiest pair. Tapping a pair opens its
 * detail page with the candlestick chart, order book and the order ticket.
 */
export default function MarketsScreen() {
  const theme = useTheme();
  const colors = useMarketColors();
  const router = useRouter();
  const queryClient = useQueryClient();
  const system = useSystemInfo();
  const stats = useMarketPairs();
  const valuation = useValuation();
  const [filter, setFilter] = useState('All');
  const [sort, setSort] = useState<{ by: Sort; descending: boolean }>({ by: 'volume', descending: true });
  const [refreshing, setRefreshing] = useState(false);

  if (system.isPending || stats.isPending) return <ActivityIndicator style={styles.loader} />;
  if (!system.data?.contracts.SwapDesk) {
    return <EmptyState icon="chart-line" title="No market" description="The swap contract or the tokens are not deployed on this network." />;
  }

  const fiat = (value: number, asset: string) => value * (valuation.prices[asset] ?? 0);
  const rows: Row[] = allPairs((system.data.assets ?? []).map((a) => a.symbol)).map((p) => {
    const key = `${p.base}/${p.quote}`;
    const stat = stats.data?.find((s) => `${s.base}/${s.quote}` === key);
    return { key, ...p, stat, fiatVolume: fiat(stat?.quoteVolume24h ?? 0, p.quote) };
  });
  const quotes = QUOTE_PRIORITY.filter((q) => rows.some((r) => r.quote === q));
  const shown = (filter === 'All' ? rows : rows.filter((r) => r.quote === filter)).sort((a, b) => {
    const value = (r: Row) =>
      sort.by === 'volume' ? r.fiatVolume : sort.by === 'change' ? (r.stat?.change24h ?? -Infinity) : sort.by === 'price' ? fiat(r.stat?.lastPrice ?? 0, r.quote) : 0;
    const order = sort.by === 'name' ? a.key.localeCompare(b.key) : value(a) - value(b);
    return sort.descending ? -order : order;
  });

  const traded = rows.filter((r) => r.stat?.change24h !== null && r.stat?.change24h !== undefined);
  const gainer = [...traded].sort((a, b) => b.stat!.change24h! - a.stat!.change24h!)[0];
  const loser = [...traded].sort((a, b) => a.stat!.change24h! - b.stat!.change24h!)[0];
  const busiest = [...rows].sort((a, b) => b.fiatVolume - a.fiatVolume)[0];
  const totalVolume = rows.reduce((sum, r) => sum + r.fiatVolume, 0);
  const totalTrades = rows.reduce((sum, r) => sum + (r.stat?.trades ?? 0), 0);

  const open = (row: Row) => router.push({ pathname: '/market/[pair]', params: { pair: `${row.base}-${row.quote}` } });
  const changeColor = (change: number | null | undefined) => (change === null || change === undefined ? colors.muted : change >= 0 ? colors.up : colors.down);
  const changeText = (change: number | null | undefined) => (change === null || change === undefined ? '—' : `${change >= 0 ? '+' : ''}${(change * 100).toFixed(2)}%`);
  const onRefresh = async () => {
    setRefreshing(true);
    await queryClient.invalidateQueries({ queryKey: ['market'] });
    setRefreshing(false);
  };
  const toggleSort = (by: Sort) => setSort((current) => ({ by, descending: current.by === by ? !current.descending : by !== 'name' }));

  const panel = [styles.panel, { backgroundColor: colors.panel, borderColor: colors.line }];

  const highlight = (label: string, icon: string, row: Row | undefined, value: string, color: string) => (
    <Pressable key={label} style={[styles.highlight, { backgroundColor: colors.panel, borderColor: colors.line }]} onPress={row ? () => open(row) : undefined} disabled={!row}>
      <View style={styles.highlightHead}>
        <Icon source={icon} size={13} color={color} />
        <Text variant="labelSmall" style={{ color: colors.muted }} numberOfLines={1}>
          {label}
        </Text>
      </View>
      <Text variant="titleSmall" style={styles.bold} numberOfLines={1}>
        {row ? row.key : '—'}
      </Text>
      <Text variant="labelMedium" style={[NUMERIC, styles.bold, { color }]} numberOfLines={1}>
        {value}
      </Text>
    </Pressable>
  );

  const head = (label: string, by: Sort, style: object) => (
    <Pressable onPress={() => toggleSort(by)} style={[styles.headCell, style]} accessibilityRole="button" accessibilityLabel={`Sort by ${label}`}>
      <Text variant="labelSmall" style={{ color: sort.by === by ? theme.colors.onSurface : colors.muted, fontWeight: sort.by === by ? '700' : '500' }}>
        {label}
      </Text>
      {sort.by === by && <Icon source={sort.descending ? 'arrow-down' : 'arrow-up'} size={11} color={theme.colors.onSurface} />}
    </Pressable>
  );

  return (
    <ScrollView style={{ backgroundColor: theme.colors.background }} contentContainerStyle={styles.content} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}>
      {/* Overview */}
      <View style={panel}>
        <View style={styles.overview}>
          <View style={styles.flex}>
            <Text variant="labelSmall" style={[styles.caps, { color: colors.muted }]}>
              24h volume
            </Text>
            <Text variant="headlineSmall" style={[NUMERIC, styles.bold]}>
              {formatFiat(totalVolume, valuation.currency)}
            </Text>
          </View>
          <View style={styles.overviewStat}>
            <Text variant="labelSmall" style={{ color: colors.muted }}>
              Markets
            </Text>
            <Text variant="titleMedium" style={[NUMERIC, styles.bold]}>
              {rows.length}
            </Text>
          </View>
          <View style={styles.overviewStat}>
            <Text variant="labelSmall" style={{ color: colors.muted }}>
              Trades 24h
            </Text>
            <Text variant="titleMedium" style={[NUMERIC, styles.bold]}>
              {totalTrades.toLocaleString('en-US')}
            </Text>
          </View>
        </View>
      </View>

      <View style={styles.highlights}>
        {highlight('Top gainer', 'trending-up', gainer, changeText(gainer?.stat?.change24h), changeColor(gainer?.stat?.change24h))}
        {highlight('Top loser', 'trending-down', loser, changeText(loser?.stat?.change24h), changeColor(loser?.stat?.change24h))}
        {highlight('Most active', 'fire', busiest, busiest ? formatFiat(busiest.fiatVolume, valuation.currency) : '—', theme.colors.onSurface)}
      </View>

      {/* Markets */}
      <View style={panel}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filters}>
          {['All', ...quotes].map((q) => {
            const active = filter === q;
            return (
              <Pressable
                key={q}
                onPress={() => setFilter(q)}
                style={[styles.filter, { borderColor: active ? theme.colors.onSurface : colors.line, backgroundColor: active ? theme.colors.surfaceVariant : 'transparent' }]}
                accessibilityRole="tab"
                accessibilityState={{ selected: active }}>
                <Text variant="labelMedium" style={{ color: active ? theme.colors.onSurface : colors.muted, fontWeight: active ? '700' : '500' }}>
                  {q === 'All' ? 'All markets' : q}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>

        <View style={[styles.headRow, { borderBottomColor: colors.line }]}>
          {head('Pair / Vol', 'volume', styles.pairCol)}
          <View style={styles.sparkCol} />
          {head('Last price', 'price', styles.priceCol)}
          {head('24h', 'change', styles.changeCol)}
        </View>

        {shown.map((row) => {
          const s = row.stat;
          const change = s?.change24h ?? null;
          const color = changeColor(change);
          const fiatPrice = s?.lastPrice ? fiat(s.lastPrice, row.quote) : 0;
          return (
            <Pressable key={row.key} onPress={() => open(row)} style={({ pressed }) => [styles.row, { borderBottomColor: colors.line }, pressed && { backgroundColor: theme.colors.surfaceVariant }]} accessibilityRole="button" accessibilityLabel={`${row.key}, open market`}>
              <View style={[styles.pairCol, styles.pairCell]}>
                <PairIcons base={row.base} quote={row.quote} size={22} />
                <View style={styles.flex}>
                  <Text variant="titleSmall" style={styles.bold} numberOfLines={1}>
                    {row.base}
                    <Text style={{ color: colors.muted, fontWeight: '500' }}>/{row.quote}</Text>
                  </Text>
                  <Text variant="labelSmall" style={[NUMERIC, { color: colors.muted }]} numberOfLines={1}>
                    {s && s.volume24h > 0 ? `Vol ${formatCompact(s.quoteVolume24h)} ${row.quote}` : s?.openOrders ? `${s.openOrders} open orders` : 'No trades yet'}
                  </Text>
                </View>
              </View>
              <View style={styles.sparkCol}>
                <Sparkline points={s?.sparkline ?? []} width={52} height={24} color={color} />
              </View>
              <View style={styles.priceCol}>
                <Text variant="bodyMedium" style={[NUMERIC, styles.bold, styles.num]} numberOfLines={1}>
                  {s?.lastPrice ? formatPrice(s.lastPrice) : '—'}
                </Text>
                <Text variant="labelSmall" style={[NUMERIC, styles.num, { color: colors.muted }]} numberOfLines={1}>
                  {fiatPrice > 0 && row.quote !== valuation.currency ? `≈ ${formatUnitPrice(fiatPrice, valuation.currency)}` : ' '}
                </Text>
              </View>
              <View style={styles.changeCol}>
                <View style={[styles.pill, { backgroundColor: change === null ? theme.colors.surfaceVariant : color }]}>
                  <Text variant="labelMedium" style={[NUMERIC, styles.bold, { color: change === null ? colors.muted : '#ffffff' }]} numberOfLines={1}>
                    {changeText(change)}
                  </Text>
                </View>
              </View>
            </Pressable>
          );
        })}
      </View>

      <Text variant="labelSmall" style={[styles.footnote, { color: colors.muted }]}>
        Prices are the last trade on the SwapDesk contract. Volume in {valuation.currency} at today&apos;s fiat prices. Tap a market to trade.
      </Text>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  loader: { marginTop: 48 },
  content: { padding: 12, gap: 10, paddingBottom: 24 },
  panel: { borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, padding: 12 },
  flex: { flex: 1, minWidth: 0 },
  bold: { fontWeight: '700' },
  caps: { textTransform: 'uppercase', letterSpacing: 0.6 },

  overview: { flexDirection: 'row', alignItems: 'flex-end', gap: 16 },
  overviewStat: { alignItems: 'flex-end' },

  highlights: { flexDirection: 'row', gap: 8 },
  highlight: { flex: 1, minWidth: 0, borderRadius: 10, borderWidth: StyleSheet.hairlineWidth, padding: 10, gap: 2 },
  highlightHead: { flexDirection: 'row', alignItems: 'center', gap: 4 },

  filters: { gap: 6, paddingBottom: 10 },
  filter: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 6, paddingHorizontal: 10, paddingVertical: 5 },
  headRow: { flexDirection: 'row', alignItems: 'center', paddingBottom: 6, borderBottomWidth: StyleSheet.hairlineWidth },
  headCell: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  row: { flexDirection: 'row', alignItems: 'center', paddingVertical: 11, borderBottomWidth: StyleSheet.hairlineWidth },
  pairCol: { flex: 1.35, minWidth: 0 },
  pairCell: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  sparkCol: { width: 60, alignItems: 'center' },
  priceCol: { flex: 1, minWidth: 0, alignItems: 'flex-end', justifyContent: 'flex-end' },
  changeCol: { width: 78, alignItems: 'flex-end', justifyContent: 'flex-end' },
  num: { textAlign: 'right' },
  pill: { borderRadius: 5, paddingVertical: 5, width: 72, alignItems: 'center' },
  footnote: { textAlign: 'center', paddingHorizontal: 12 },
});
