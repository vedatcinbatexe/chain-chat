import { useState } from 'react';
import { Pressable, StyleSheet, View, type GestureResponderEvent } from 'react-native';
import { ActivityIndicator, Icon, Text, useTheme } from 'react-native-paper';
import Svg, { Defs, Line, LinearGradient, Path, Rect, Stop, Text as SvgText } from 'react-native-svg';

import { useCandles, type Candle, type CandleInterval } from '@/api/market';
import { formatCompact, formatPrice, priceTicks } from './book';
import { NUMERIC, useMarketColors } from './colors';

const HEIGHT = 250;
/** Room on the right for the price axis. */
const AXIS = 58;
const TOP = 10;
/** Volume bars under the price, and the time axis under those. */
const VOLUME = 34;
const BOTTOM = 20;

/** Each range is a fixed number of candles of one width — few enough to read on a phone. */
const RANGES: { key: string; interval: CandleInterval; count: number }[] = [
  { key: '1H', interval: '1m', count: 60 },
  { key: '6H', interval: '5m', count: 72 },
  { key: '24H', interval: '30m', count: 48 },
  { key: '7D', interval: '4h', count: 42 },
];
type Mode = 'candles' | 'line';

const timeLabel = (iso: string, spanMs: number) =>
  spanMs <= 24 * 60 * 60 * 1000
    ? new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
    : new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

/**
 * The pair's price over time, drawn like an exchange chart (SDD §6.11): OHLC candles (or a line through the closes)
 * built by the server from every fill, volume bars underneath, a price axis on the right with the last price tagged,
 * and a time axis. Dragging across the chart reads out the candle under the finger.
 */
export function PriceChart({ base, quote }: { base: string; quote: string }) {
  const theme = useTheme();
  const colors = useMarketColors();
  const [width, setWidth] = useState(0);
  const [rangeKey, setRangeKey] = useState('1H');
  const [mode, setMode] = useState<Mode>('candles');
  const [touched, setTouched] = useState<number | null>(null);

  const range = RANGES.find((r) => r.key === rangeKey)!;
  const query = useCandles(base, quote, range.interval, range.count);
  const candles = query.data ?? [];

  const plotW = Math.max(0, width - AXIS);
  const priceH = HEIGHT - TOP - VOLUME - BOTTOM;
  const slot = candles.length > 0 ? plotW / candles.length : 0;
  const indexAt = (event: GestureResponderEvent) => Math.min(candles.length - 1, Math.max(0, Math.floor(event.nativeEvent.locationX / (slot || 1))));
  const shown: Candle | undefined = candles[touched ?? candles.length - 1];

  let body: React.ReactNode = null;
  if (width > 0 && query.isPending) {
    body = <ActivityIndicator style={{ height: HEIGHT }} />;
  } else if (width > 0 && candles.length === 0) {
    body = (
      <View style={[styles.empty, { height: HEIGHT, borderColor: colors.line }]}>
        <Text variant="bodySmall" style={{ color: colors.muted }}>
          No trades in {base}/{quote} in the last {range.key} — the chart starts with the first fill.
        </Text>
      </View>
    );
  } else if (width > 0) {
    let low = Math.min(...candles.map((c) => c.low));
    let high = Math.max(...candles.map((c) => c.high));
    const pad = (high - low || high || 1) * 0.08;
    low = Math.max(0, low - pad);
    high += pad;
    const y = (price: number) => TOP + (1 - (price - low) / (high - low)) * priceH;
    const cx = (i: number) => (i + 0.5) * slot;
    const maxVolume = Math.max(...candles.map((c) => c.volume), 0);
    const volumeTop = TOP + priceH + 4;
    const volumeH = VOLUME - 6;

    const last = candles[candles.length - 1].close;
    const lastY = y(last);
    const rising = last >= candles[0].open;
    const trend = rising ? colors.up : colors.down;
    const ticks = priceTicks(low, high, 4).filter((t) => t >= low && t <= high);
    const bodyW = Math.max(1, slot * 0.62);
    const spanMs = Date.parse(candles[candles.length - 1].time) - Date.parse(candles[0].time);
    const labels = [0, Math.floor(candles.length / 2), candles.length - 1];

    const line = candles.map((c, i) => `${i === 0 ? 'M' : 'L'}${cx(i).toFixed(1)},${y(c.close).toFixed(1)}`).join(' ');
    const area = `${line} L${cx(candles.length - 1).toFixed(1)},${(TOP + priceH).toFixed(1)} L${cx(0).toFixed(1)},${(TOP + priceH).toFixed(1)} Z`;

    body = (
      <View
        onStartShouldSetResponder={() => true}
        onResponderGrant={(e) => setTouched(indexAt(e))}
        onResponderMove={(e) => setTouched(indexAt(e))}
        onResponderRelease={() => setTouched(null)}
        onResponderTerminate={() => setTouched(null)}>
        <Svg width={width} height={HEIGHT}>
          <Defs>
            <LinearGradient id="area" x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0" stopColor={trend} stopOpacity={0.25} />
              <Stop offset="1" stopColor={trend} stopOpacity={0} />
            </LinearGradient>
          </Defs>

          {ticks.map((t) => (
            <Line key={`g${t}`} x1={0} x2={plotW} y1={y(t)} y2={y(t)} stroke={colors.line} strokeWidth={StyleSheet.hairlineWidth} />
          ))}
          {ticks.map((t) =>
            Math.abs(y(t) - lastY) < 12 ? null : (
              <SvgText key={`t${t}`} x={plotW + 8} y={y(t) + 4} fontSize={10} fill={colors.muted}>
                {formatPrice(t)}
              </SvgText>
            ),
          )}

          {mode === 'line' ? (
            <>
              <Path d={area} fill="url(#area)" />
              <Path d={line} stroke={trend} strokeWidth={1.8} fill="none" strokeLinejoin="round" />
            </>
          ) : (
            candles.map((c, i) => {
              if (c.trades === 0) {
                // A quiet bucket: just the price it stood at.
                return <Line key={c.time} x1={cx(i) - bodyW / 2} x2={cx(i) + bodyW / 2} y1={y(c.close)} y2={y(c.close)} stroke={colors.muted} strokeWidth={1} />;
              }
              const up = c.close >= c.open;
              const color = up ? colors.up : colors.down;
              const top = y(Math.max(c.open, c.close));
              const bodyH = Math.max(1, Math.abs(y(c.open) - y(c.close)));
              return [
                <Line key={`w${c.time}`} x1={cx(i)} x2={cx(i)} y1={y(c.high)} y2={y(c.low)} stroke={color} strokeWidth={1} />,
                <Rect key={`b${c.time}`} x={cx(i) - bodyW / 2} y={top} width={bodyW} height={bodyH} fill={color} />,
              ];
            })
          )}

          {/* Volume */}
          {maxVolume > 0 &&
            candles.map((c, i) =>
              c.volume > 0 ? (
                <Rect
                  key={`v${c.time}`}
                  x={cx(i) - bodyW / 2}
                  y={volumeTop + volumeH * (1 - c.volume / maxVolume)}
                  width={bodyW}
                  height={Math.max(1, volumeH * (c.volume / maxVolume))}
                  fill={c.close >= c.open ? colors.up : colors.down}
                  opacity={0.35}
                />
              ) : null,
            )}

          {/* The last price, tagged on the axis. */}
          <Line x1={0} x2={plotW} y1={lastY} y2={lastY} stroke={trend} strokeWidth={1} strokeDasharray="3 3" />
          <Rect x={plotW + 2} y={lastY - 9} width={AXIS - 4} height={18} rx={3} fill={trend} />
          <SvgText x={plotW + AXIS / 2} y={lastY + 4} fontSize={10} fontWeight="700" fill="#ffffff" textAnchor="middle">
            {formatPrice(last)}
          </SvgText>

          {/* The candle under the finger. */}
          {touched !== null && <Line x1={cx(touched)} x2={cx(touched)} y1={TOP} y2={volumeTop + volumeH} stroke={theme.colors.onSurfaceVariant} strokeWidth={1} strokeDasharray="2 3" />}

          <Line x1={0} x2={plotW} y1={TOP + priceH} y2={TOP + priceH} stroke={colors.line} strokeWidth={StyleSheet.hairlineWidth} />
          {labels.map((index, i) => (
            <SvgText
              key={`x${i}`}
              x={i === 0 ? 2 : i === labels.length - 1 ? plotW - 2 : plotW / 2}
              y={HEIGHT - 5}
              fontSize={10}
              fill={colors.muted}
              textAnchor={i === 0 ? 'start' : i === labels.length - 1 ? 'end' : 'middle'}>
              {timeLabel(candles[index].time, spanMs)}
            </SvgText>
          ))}
        </Svg>
      </View>
    );
  }

  const readout = (label: string, value: string, color?: string) => (
    <Text variant="labelSmall" style={[NUMERIC, { color: colors.muted }]}>
      {label} <Text style={[NUMERIC, styles.semi, { color: color ?? theme.colors.onSurface }]}>{value}</Text>
    </Text>
  );
  const shownColor = shown && shown.trades > 0 ? (shown.close >= shown.open ? colors.up : colors.down) : undefined;

  return (
    <View>
      <View style={styles.toolbar}>
        {RANGES.map((r) => (
          <Pressable
            key={r.key}
            onPress={() => setRangeKey(r.key)}
            style={[styles.range, rangeKey === r.key && { backgroundColor: theme.colors.surfaceVariant }]}
            accessibilityRole="button"
            accessibilityState={{ selected: rangeKey === r.key }}>
            <Text variant="labelMedium" style={[NUMERIC, { color: rangeKey === r.key ? theme.colors.onSurface : colors.muted, fontWeight: rangeKey === r.key ? '700' : '500' }]}>
              {r.key}
            </Text>
          </Pressable>
        ))}
        <View style={styles.flex} />
        <View style={[styles.modes, { borderColor: colors.line }]}>
          {(
            [
              ['candles', 'chart-box-outline', 'Candlestick chart'],
              ['line', 'chart-line-variant', 'Line chart'],
            ] as const
          ).map(([key, icon, label]) => (
            <Pressable
              key={key}
              onPress={() => setMode(key)}
              style={[styles.mode, mode === key && { backgroundColor: theme.colors.surfaceVariant }]}
              accessibilityRole="button"
              accessibilityLabel={label}
              accessibilityState={{ selected: mode === key }}>
              <Icon source={icon} size={15} color={mode === key ? theme.colors.onSurface : colors.muted} />
            </Pressable>
          ))}
        </View>
      </View>

      <View style={styles.readout}>
        {shown ? (
          <>
            <Text variant="labelSmall" style={[NUMERIC, { color: colors.muted }]}>
              {new Date(shown.time).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} · {range.interval}
            </Text>
            {readout('O', formatPrice(shown.open), shownColor)}
            {readout('H', formatPrice(shown.high), shownColor)}
            {readout('L', formatPrice(shown.low), shownColor)}
            {readout('C', formatPrice(shown.close), shownColor)}
            {readout('Vol', formatCompact(shown.volume))}
          </>
        ) : (
          <Text variant="labelSmall" style={{ color: colors.muted }}>
            {' '}
          </Text>
        )}
      </View>
      <View onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>{body}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  toolbar: { flexDirection: 'row', alignItems: 'center', gap: 2, marginBottom: 4 },
  range: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 6 },
  flex: { flex: 1 },
  semi: { fontWeight: '600' },
  modes: { flexDirection: 'row', borderWidth: StyleSheet.hairlineWidth, borderRadius: 6, overflow: 'hidden' },
  mode: { paddingHorizontal: 8, paddingVertical: 4 },
  readout: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 8, rowGap: 2, minHeight: 16, marginBottom: 2 },
  empty: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 8, alignItems: 'center', justifyContent: 'center', padding: 16 },
});
