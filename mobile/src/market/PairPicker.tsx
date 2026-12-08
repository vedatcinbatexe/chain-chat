import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Icon, IconButton, Modal, Portal, Text, useTheme } from 'react-native-paper';

import type { MarketPair } from '@/api/market';
import { ASSET_ICONS, assetColor } from '@/theme/palette';
import { formatPrice, QUOTE_PRIORITY } from './book';
import { NUMERIC, useMarketColors } from './colors';

export interface PairOption {
  key: string;
  base: string;
  quote: string;
}

/** The two assets of a pair as overlapping coins, base in front. */
export function PairIcons({ base, quote, size = 24 }: { base: string; quote: string; size?: number }) {
  const colors = useMarketColors();
  const coin = (symbol: string) => ({ width: size, height: size, borderRadius: size / 2, backgroundColor: assetColor(symbol) });
  return (
    <View style={[styles.icons, { width: size * 1.6 }]}>
      <View style={[styles.coin, coin(base), styles.front]}>
        <Icon source={ASSET_ICONS[base] ?? 'circle-outline'} size={size * 0.58} color="#ffffff" />
      </View>
      <View style={[styles.coin, coin(quote), { marginLeft: -size * 0.4, borderWidth: 2, borderColor: colors.panel, width: size + 2, height: size + 2, borderRadius: (size + 2) / 2 }]}>
        <Icon source={ASSET_ICONS[quote] ?? 'circle-outline'} size={size * 0.58} color="#ffffff" />
      </View>
    </View>
  );
}

interface Props {
  visible: boolean;
  pairs: PairOption[];
  current: string;
  statOf: (key: string) => MarketPair | undefined;
  onSelect: (key: string) => void;
  onDismiss: () => void;
}

/**
 * The market list: every pair the deployed assets form, filtered by quote currency, with its last price, trade count
 * and open orders — like the markets screen of an exchange.
 */
export function PairPicker({ visible, pairs, current, statOf, onSelect, onDismiss }: Props) {
  const theme = useTheme();
  const colors = useMarketColors();
  const [filter, setFilter] = useState<string>('All');
  const quotes = QUOTE_PRIORITY.filter((q) => pairs.some((p) => p.quote === q));
  const shown = filter === 'All' ? pairs : pairs.filter((p) => p.quote === filter);

  return (
    <Portal>
      <Modal visible={visible} onDismiss={onDismiss} style={styles.top} contentContainerStyle={[styles.sheet, { backgroundColor: theme.colors.surface, borderColor: colors.line }]}>
        <View style={styles.header}>
          <Text variant="titleMedium" style={styles.bold}>
            Markets
          </Text>
          <IconButton icon="close" size={20} onPress={onDismiss} accessibilityLabel="Close" style={styles.close} />
        </View>

        <View style={styles.filters}>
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
                  {q === 'All' ? 'All' : `${q} markets`}
                </Text>
              </Pressable>
            );
          })}
        </View>

        <View style={[styles.headRow, { borderBottomColor: colors.line }]}>
          <Text variant="labelSmall" style={[styles.pairCol, { color: colors.muted }]}>
            Pair
          </Text>
          <Text variant="labelSmall" style={[styles.col, styles.num, { color: colors.muted }]}>
            Last price
          </Text>
          <Text variant="labelSmall" style={[styles.ordersCol, styles.num, { color: colors.muted }]}>
            Open
          </Text>
        </View>

        <ScrollView style={styles.list}>
          {shown.map((p) => {
            const s = statOf(p.key);
            const selected = p.key === current;
            return (
              <Pressable
                key={p.key}
                onPress={() => onSelect(p.key)}
                style={[styles.row, { borderBottomColor: colors.line }, selected && { backgroundColor: theme.colors.surfaceVariant }]}
                accessibilityRole="button"
                accessibilityState={{ selected }}>
                <View style={[styles.pairCol, styles.pairCell]}>
                  <PairIcons base={p.base} quote={p.quote} size={22} />
                  <View style={styles.flex}>
                    <Text variant="titleSmall" style={styles.bold}>
                      {p.base}
                      <Text style={{ color: colors.muted, fontWeight: '500' }}>/{p.quote}</Text>
                    </Text>
                    <Text variant="labelSmall" style={{ color: colors.muted }}>
                      {s?.trades ? `${s.trades.toLocaleString('en-US')} trade${s.trades === 1 ? '' : 's'} · 24h` : s?.lastPrice ? 'No trades in 24h' : 'No trades yet'}
                    </Text>
                  </View>
                </View>
                <Text variant="bodyMedium" style={[NUMERIC, styles.col, styles.num, styles.semi]} numberOfLines={1}>
                  {s?.lastPrice ? formatPrice(s.lastPrice) : '—'}
                </Text>
                <Text variant="bodyMedium" style={[NUMERIC, styles.ordersCol, styles.num, { color: s?.openOrders ? theme.colors.onSurface : colors.muted }]}>
                  {s?.openOrders ?? 0}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
      </Modal>
    </Portal>
  );
}

const styles = StyleSheet.create({
  top: { justifyContent: 'flex-start', paddingTop: 56 },
  sheet: { marginHorizontal: 14, borderRadius: 14, borderWidth: StyleSheet.hairlineWidth, paddingVertical: 12, maxHeight: '82%' },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16 },
  close: { margin: 0 },
  bold: { fontWeight: '700' },
  semi: { fontWeight: '600' },
  flex: { flex: 1, minWidth: 0 },
  filters: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, paddingHorizontal: 16, paddingVertical: 10 },
  filter: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 6, paddingHorizontal: 10, paddingVertical: 5 },
  headRow: { flexDirection: 'row', paddingHorizontal: 16, paddingBottom: 6, borderBottomWidth: StyleSheet.hairlineWidth },
  list: { flexGrow: 0 },
  row: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth },
  pairCol: { flex: 1.4, minWidth: 0 },
  pairCell: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  col: { flex: 1, minWidth: 0 },
  ordersCol: { width: 48 },
  num: { textAlign: 'right' },
  icons: { flexDirection: 'row', alignItems: 'center' },
  coin: { alignItems: 'center', justifyContent: 'center' },
  front: { zIndex: 1 },
});
