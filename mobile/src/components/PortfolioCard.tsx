import { Pressable, StyleSheet, View } from 'react-native';
import { ActivityIndicator, Icon, Text, useTheme } from 'react-native-paper';
import type { Address } from 'viem';

import { formatFiat, formatUnitPrice, useValuation, type Fiat } from '@/chain/fiat';
import { buildPortfolio, formatAmount, formatWeight } from '@/chain/portfolio';
import { useBalances } from '@/chain/useBalances';
import { ASSET_ICONS, assetColor } from '@/theme/palette';
import { DonutChart } from './DonutChart';

/**
 * What a wallet holds and how it is split: a ring chart of each asset's share of the total value, and one row per
 * asset with its balance and value. Balances are read directly from the chain; each asset is priced in USD or TRY
 * (the user's choice) from the order book's fiat pairs — the last ETH/USD trade, BTC/TRY through USD/TRY, and so on.
 */
export function PortfolioCard({ address }: { address: Address | null | undefined }) {
  const theme = useTheme();
  const balances = useBalances(address);
  const valuation = useValuation();
  const { currency } = valuation;

  if (balances.isPending) return <ActivityIndicator style={styles.loader} />;
  if (balances.isError) {
    return (
      <Text variant="bodySmall" style={{ color: theme.colors.error }}>
        Could not read balances from the chain.
      </Text>
    );
  }

  const portfolio = buildPortfolio(balances.data.assets, valuation.prices);
  const estimated = valuation.estimated || portfolio.slices.some((slice) => slice.amount > 0 && valuation.sources[slice.symbol]?.source === 'Reference');
  const colored = portfolio.slices.map((slice, index) => ({ ...slice, color: assetColor(slice.symbol, index) }));
  const largest = colored[0];

  /** "$3,600 · ETH/USD", or "~$98,000 · reference" for an asset that never traded. */
  const priceLine = (symbol: string) => {
    const price = valuation.prices[symbol];
    if (price === undefined) return 'No price';
    const source = valuation.sources[symbol];
    if (!source || source.source === 'Reference') return `~${formatUnitPrice(price, currency)} · reference`;
    if (symbol === currency) return formatUnitPrice(price, currency);
    return `${formatUnitPrice(price, currency)} · ${source.pair}`;
  };

  return (
    <View style={styles.container}>
      <View style={styles.toolbar}>
        <Text variant="labelMedium" style={{ color: theme.colors.onSurfaceVariant }}>
          Valued in
        </Text>
        <View style={[styles.toggle, { backgroundColor: theme.colors.surfaceVariant }]}>
          {(['USD', 'TRY'] as Fiat[]).map((option) => (
            <Pressable
              key={option}
              onPress={() => valuation.setCurrency(option)}
              style={[styles.toggleItem, currency === option && { backgroundColor: theme.colors.primary }]}
              accessibilityRole="button"
              accessibilityState={{ selected: currency === option }}>
              <Text variant="labelMedium" style={[styles.bold, { color: currency === option ? theme.colors.onPrimary : theme.colors.onSurfaceVariant }]}>
                {option}
              </Text>
            </Pressable>
          ))}
        </View>
      </View>
      <View style={styles.chartRow}>
        <DonutChart slices={colored.map((slice) => ({ key: slice.symbol, color: slice.color, weight: slice.weight }))} trackColor={theme.colors.surfaceVariant}>
          <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant }}>
            {estimated ? 'Estimated value' : 'Total value'}
          </Text>
          <Text variant="titleLarge" style={styles.bold} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.6}>
            {formatFiat(portfolio.total, currency)}
          </Text>
          {portfolio.total > 0 && largest && (
            <Text variant="labelSmall" style={{ color: largest.color }} numberOfLines={1}>
              {formatWeight(largest.weight)} {largest.symbol}
            </Text>
          )}
        </DonutChart>
      </View>

      {/* One stacked bar: the same split as the ring, readable as lengths. */}
      {portfolio.total > 0 && (
        <View style={[styles.stack, { backgroundColor: theme.colors.surfaceVariant }]}>
          {colored
            .filter((slice) => slice.weight > 0)
            .map((slice) => (
              <View key={slice.symbol} style={{ flexGrow: slice.weight, flexBasis: 3, backgroundColor: slice.color }} />
            ))}
        </View>
      )}

      <View style={styles.rows}>
        {colored.map((slice) => (
          <View key={slice.symbol} style={styles.row}>
            <View style={[styles.assetIcon, { backgroundColor: slice.color }]}>
              <Icon source={ASSET_ICONS[slice.symbol] ?? 'circle-multiple-outline'} size={18} color="white" />
            </View>
            <View style={styles.rowText}>
              <Text variant="titleSmall" numberOfLines={1}>
                {slice.symbol}
              </Text>
              <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant }} numberOfLines={1}>
                {priceLine(slice.symbol)}
              </Text>
            </View>
            <View style={styles.rowAmounts}>
              <Text variant="titleSmall" style={styles.bold} numberOfLines={1}>
                {formatAmount(slice.amount)}
              </Text>
              <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant }} numberOfLines={1}>
                {formatFiat(slice.value, currency)} · {formatWeight(slice.weight)}
              </Text>
            </View>
          </View>
        ))}
      </View>

      <Text variant="labelSmall" style={[styles.note, { color: theme.colors.outline }]}>
        Balances are read from the blockchain and priced at the last trades of the fiat pairs on the market. 1 USD ={' '}
        {valuation.usdTry.toLocaleString('en-US', { maximumFractionDigits: 4 })} TRY
        {valuation.usdTrySource === 'Market' ? ' (USD/TRY market)' : ' (reference rate)'}.
        {estimated ? ' Prices marked ~ are reference estimates: those assets have not traded yet.' : ''}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { gap: 14 },
  toolbar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 8 },
  toggle: { flexDirection: 'row', borderRadius: 8, padding: 2 },
  toggleItem: { paddingHorizontal: 12, paddingVertical: 4, borderRadius: 6 },
  loader: { marginVertical: 32 },
  chartRow: { alignItems: 'center' },
  bold: { fontWeight: '700' },
  stack: { flexDirection: 'row', height: 8, borderRadius: 4, overflow: 'hidden', gap: 2 },
  rows: { gap: 12 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  assetIcon: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  rowText: { flex: 1, minWidth: 0 },
  rowAmounts: { alignItems: 'flex-end', maxWidth: '55%' },
  note: { textAlign: 'center' },
});
