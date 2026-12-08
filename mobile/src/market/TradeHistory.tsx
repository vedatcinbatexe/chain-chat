import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { ActivityIndicator, Button, Text, useTheme } from 'react-native-paper';

import { useMyTrades, type MyTrade } from '@/api/market';
import { formatCompact, formatPrice, formatUnitsShort, tradeSummary } from './book';
import { NUMERIC, useMarketColors } from './colors';

const PAGE = 25;

const when = (iso: string) => {
  const date = new Date(iso);
  return `${date.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })} ${date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`;
};

/**
 * The user's own trades (SDD §6.11): every fill where they took an order (taker) or their order was taken (maker),
 * for the selected pair with a summary of what was bought and sold, or across every pair.
 */
export function TradeHistory({ base, quote }: { base: string; quote: string }) {
  const theme = useTheme();
  const colors = useMarketColors();
  const [scope, setScope] = useState<'pair' | 'all'>('pair');
  const [shown, setShown] = useState(PAGE);
  const pairScope = scope === 'pair';
  const history = useMyTrades(pairScope ? base : null, pairScope ? quote : null);
  const trades = history.data ?? [];
  const summary = tradeSummary(trades);

  const figure = (label: string, value: string, detail?: string, color?: string) => (
    <View style={styles.figure}>
      <Text variant="labelSmall" style={{ color: colors.muted }}>
        {label}
      </Text>
      <Text variant="labelLarge" style={[NUMERIC, styles.semi, color ? { color } : null]} numberOfLines={1}>
        {value}
      </Text>
      {detail && (
        <Text variant="labelSmall" style={[NUMERIC, { color: colors.muted }]} numberOfLines={1}>
          {detail}
        </Text>
      )}
    </View>
  );

  const row = (t: MyTrade) => {
    const buy = t.side === 'buy';
    const sideColor = buy ? colors.up : colors.down;
    return (
      <View key={`${t.txHash}-${t.orderId}-${t.baseAmount}`} style={[styles.trade, { borderBottomColor: colors.line }]}>
        <View style={styles.tradeTop}>
          <View style={[styles.badge, { backgroundColor: buy ? colors.upSoft : colors.downSoft }]}>
            <Text variant="labelSmall" style={[styles.bold, { color: sideColor }]}>
              {buy ? 'BUY' : 'SELL'}
            </Text>
          </View>
          <Text variant="labelMedium" style={styles.bold}>
            {t.base}/{t.quote}
          </Text>
          <View style={[styles.role, { borderColor: colors.line }]}>
            <Text variant="labelSmall" style={{ color: colors.muted }}>
              {t.role === 'maker' ? 'Maker' : 'Taker'}
            </Text>
          </View>
          <View style={styles.flex} />
          <Text variant="labelSmall" style={[NUMERIC, { color: colors.muted }]}>
            {when(t.filledAt)}
          </Text>
        </View>
        <View style={styles.cells}>
          <View style={styles.cell}>
            <Text variant="labelSmall" style={{ color: colors.muted }}>
              Price
            </Text>
            <Text variant="bodySmall" style={[NUMERIC, styles.semi, { color: sideColor }]} numberOfLines={1}>
              {formatPrice(t.price)}
            </Text>
          </View>
          <View style={styles.cell}>
            <Text variant="labelSmall" style={[styles.num, { color: colors.muted }]}>
              Amount ({t.base})
            </Text>
            <Text variant="bodySmall" style={[NUMERIC, styles.num]} numberOfLines={1}>
              {formatUnitsShort(t.baseAmount)}
            </Text>
          </View>
          <View style={styles.cell}>
            <Text variant="labelSmall" style={[styles.num, { color: colors.muted }]}>
              Total ({t.quote})
            </Text>
            <Text variant="bodySmall" style={[NUMERIC, styles.num]} numberOfLines={1}>
              {formatUnitsShort(t.quoteAmount)}
            </Text>
          </View>
        </View>
        <Text variant="labelSmall" style={[NUMERIC, { color: colors.muted }]} numberOfLines={1}>
          {buy ? 'From' : 'To'} {t.counterpartyUsername ? `@${t.counterpartyUsername}` : `${t.counterparty.slice(0, 8)}…`} · order #{t.orderId} · tx {t.txHash.slice(0, 10)}…
        </Text>
      </View>
    );
  };

  return (
    <View>
      <View style={[styles.scope, { backgroundColor: theme.colors.surfaceVariant }]}>
        {(
          [
            ['pair', `${base}/${quote}`],
            ['all', 'All pairs'],
          ] as const
        ).map(([key, label]) => {
          const active = scope === key;
          return (
            <Pressable
              key={key}
              onPress={() => {
                setScope(key);
                setShown(PAGE);
              }}
              style={[styles.scopeTab, active && { backgroundColor: theme.colors.surface }]}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}>
              <Text variant="labelMedium" style={{ color: active ? theme.colors.onSurface : colors.muted, fontWeight: active ? '700' : '500' }}>
                {label}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {history.isPending ? (
        <ActivityIndicator style={styles.loading} />
      ) : trades.length === 0 ? (
        <Text variant="bodySmall" style={[styles.empty, { color: colors.muted }]}>
          {pairScope ? `You have not traded ${base}/${quote} yet.` : 'You have not traded yet.'} Your fills appear here — orders you took and orders of yours that were taken.
        </Text>
      ) : (
        <>
          {pairScope && (
            <View style={[styles.summary, { borderColor: colors.line }]}>
              {figure(`Bought (${base})`, summary.bought > 0 ? formatCompact(summary.bought) : '—', summary.avgBuy !== null ? `avg ${formatPrice(summary.avgBuy)}` : undefined, summary.bought > 0 ? colors.up : undefined)}
              {figure(`Sold (${base})`, summary.sold > 0 ? formatCompact(summary.sold) : '—', summary.avgSell !== null ? `avg ${formatPrice(summary.avgSell)}` : undefined, summary.sold > 0 ? colors.down : undefined)}
              {figure(`Net (${quote})`, formatCompact(summary.received - summary.spent), `${summary.trades} trade${summary.trades === 1 ? '' : 's'}`)}
            </View>
          )}
          {trades.slice(0, shown).map(row)}
          {trades.length > shown && (
            <Button compact mode="text" onPress={() => setShown(shown + PAGE)} style={styles.more}>
              Show more ({trades.length - shown})
            </Button>
          )}
          {!pairScope && (
            <Text variant="labelSmall" style={[styles.footnote, { color: colors.muted }]}>
              {trades.length} fill{trades.length === 1 ? '' : 's'} · totals across pairs are not added up, their prices are in different currencies.
            </Text>
          )}
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  bold: { fontWeight: '700' },
  semi: { fontWeight: '600' },
  flex: { flex: 1 },
  scope: { flexDirection: 'row', borderRadius: 8, padding: 3, marginBottom: 8, alignSelf: 'flex-start' },
  scopeTab: { paddingHorizontal: 12, paddingVertical: 5, borderRadius: 6 },
  loading: { marginVertical: 16 },
  empty: { paddingVertical: 12, textAlign: 'center' },
  summary: { flexDirection: 'row', gap: 8, borderWidth: StyleSheet.hairlineWidth, borderRadius: 8, padding: 10, marginBottom: 4 },
  figure: { flex: 1, minWidth: 0, gap: 1 },
  trade: { paddingVertical: 10, gap: 6, borderBottomWidth: StyleSheet.hairlineWidth },
  tradeTop: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  badge: { borderRadius: 4, paddingHorizontal: 6, paddingVertical: 1 },
  role: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 4, paddingHorizontal: 5 },
  cells: { flexDirection: 'row', gap: 8 },
  cell: { flex: 1, minWidth: 0 },
  num: { textAlign: 'right' },
  more: { alignSelf: 'center', marginTop: 4 },
  footnote: { marginTop: 8, textAlign: 'center' },
});
