import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Text, useTheme } from 'react-native-paper';
import Svg, { Circle, Defs, Line, LinearGradient, Path, Rect, Stop, Text as SvgText } from 'react-native-svg';

import type { Trade } from '@/api/market';
import { formatPrice, priceTicks } from './book';
import { NUMERIC, useMarketColors } from './colors';

const HEIGHT = 220;
/** Room on the right for the price axis. */
const AXIS = 58;
const TOP = 14;
/** Room at the bottom for the time axis. */
const BOTTOM = 22;

const RANGES = [
  { key: '1H', ms: 60 * 60 * 1000 },
  { key: '24H', ms: 24 * 60 * 60 * 1000 },
  { key: '7D', ms: 7 * 24 * 60 * 60 * 1000 },
  { key: 'All', ms: null },
] as const;
type RangeKey = (typeof RANGES)[number]['key'];

const timeLabel = (ms: number, spanMs: number) =>
  spanMs < 24 * 60 * 60 * 1000
    ? new Date(ms).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
    : new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

interface Props {
  trades: Trade[];
  /** When the trades were fetched: the right edge of the 1H / 24H / 7D windows. */
  asOf: number;
}

/**
 * Price over time for one pair, drawn like an exchange chart: an area under the last-traded-price line (green when
 * the window rose, red when it fell), a price axis on the right with the last price tagged, a time axis below and
 * a small marker for every fill (green buy, red sell).
 */
export function PriceChart({ trades, asOf }: Props) {
  const theme = useTheme();
  const colors = useMarketColors();
  const [width, setWidth] = useState(0);
  const [range, setRange] = useState<RangeKey>('All');

  const windowMs = RANGES.find((r) => r.key === range)!.ms;
  const points = trades
    .map((t) => ({ price: t.price, time: Date.parse(t.filledAt), side: t.side }))
    .filter((p) => windowMs === null || asOf - p.time <= windowMs)
    .sort((a, b) => a.time - b.time);

  const plotW = Math.max(0, width - AXIS);
  const plotH = HEIGHT - TOP - BOTTOM;

  let body: React.ReactNode = null;
  if (width > 0 && points.length === 0) {
    body = (
      <View style={[styles.empty, { height: HEIGHT, borderColor: colors.line }]}>
        <Text variant="bodySmall" style={{ color: colors.muted }}>
          {trades.length === 0 ? 'No trades yet — the chart starts with the first fill.' : `No trades in the last ${range}.`}
        </Text>
      </View>
    );
  } else if (width > 0) {
    const prices = points.map((p) => p.price);
    let low = Math.min(...prices);
    let high = Math.max(...prices);
    const pad = (high - low || high || 1) * 0.12;
    low = Math.max(0, low - pad);
    high += pad;
    const start = windowMs === null ? points[0].time : asOf - windowMs;
    const end = windowMs === null ? points[points.length - 1].time : asOf;
    const span = end - start;
    // A little room inside both edges so the first and last markers are not cut in half.
    const inset = 6;
    const x = (time: number) => (span <= 0 ? plotW / 2 : inset + ((time - start) / span) * (plotW - inset * 2));
    const y = (price: number) => TOP + (1 - (price - low) / (high - low)) * plotH;

    // A step-free line through every fill, carried flat to the right edge: the price stands until the next trade.
    const coords = points.map((p) => ({ x: x(p.time), y: y(p.price), side: p.side }));
    if (coords.length === 1) coords.unshift({ x: 0, y: coords[0].y, side: coords[0].side });
    const lastY = coords[coords.length - 1].y;
    const line = [...coords.map((c, i) => `${i === 0 ? 'M' : 'L'}${c.x.toFixed(1)},${c.y.toFixed(1)}`), `L${plotW.toFixed(1)},${lastY.toFixed(1)}`].join(' ');
    const area = `${line} L${plotW.toFixed(1)},${(TOP + plotH).toFixed(1)} L${coords[0].x.toFixed(1)},${(TOP + plotH).toFixed(1)} Z`;

    const last = prices[prices.length - 1];
    const rising = last >= prices[0];
    const trend = rising ? colors.up : colors.down;
    const ticks = priceTicks(low, high, 4).filter((t) => t >= low && t <= high);
    const times = span > 0 ? [start, start + span / 2, end] : [start];

    body = (
      <Svg width={width} height={HEIGHT}>
        <Defs>
          <LinearGradient id="area" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor={trend} stopOpacity={0.28} />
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

        <Path d={area} fill="url(#area)" />
        <Path d={line} stroke={trend} strokeWidth={1.8} fill="none" strokeLinejoin="round" />
        {points.map((p, i) => (
          <Circle key={i} cx={x(p.time)} cy={y(p.price)} r={2.6} fill={p.side === 'buy' ? colors.up : colors.down} stroke={theme.colors.background} strokeWidth={1} />
        ))}

        {/* The last price, tagged on the axis. */}
        <Line x1={0} x2={plotW} y1={lastY} y2={lastY} stroke={trend} strokeWidth={1} strokeDasharray="3 3" />
        <Rect x={plotW + 2} y={lastY - 9} width={AXIS - 4} height={18} rx={3} fill={trend} />
        <SvgText x={plotW + AXIS / 2} y={lastY + 4} fontSize={10} fontWeight="700" fill="#ffffff" textAnchor="middle">
          {formatPrice(last)}
        </SvgText>

        <Line x1={0} x2={plotW} y1={TOP + plotH} y2={TOP + plotH} stroke={colors.line} strokeWidth={StyleSheet.hairlineWidth} />
        {times.map((t, i) => (
          <SvgText
            key={`x${i}`}
            x={times.length === 1 ? plotW / 2 : i === 0 ? 2 : i === times.length - 1 ? plotW - 2 : plotW / 2}
            y={HEIGHT - 6}
            fontSize={10}
            fill={colors.muted}
            textAnchor={times.length === 1 ? 'middle' : i === 0 ? 'start' : i === times.length - 1 ? 'end' : 'middle'}>
            {timeLabel(t, span)}
          </SvgText>
        ))}
      </Svg>
    );
  }

  return (
    <View>
      <View style={styles.toolbar}>
        {RANGES.map((r) => (
          <Pressable key={r.key} onPress={() => setRange(r.key)} style={[styles.range, range === r.key && { backgroundColor: theme.colors.surfaceVariant }]} accessibilityRole="button" accessibilityState={{ selected: range === r.key }}>
            <Text variant="labelMedium" style={[NUMERIC, { color: range === r.key ? theme.colors.onSurface : colors.muted, fontWeight: range === r.key ? '700' : '500' }]}>
              {r.key}
            </Text>
          </Pressable>
        ))}
        <View style={styles.flex} />
        <View style={[styles.dot, { backgroundColor: colors.up }]} />
        <Text variant="labelSmall" style={{ color: colors.muted }}>
          Buy
        </Text>
        <View style={[styles.dot, { backgroundColor: colors.down }]} />
        <Text variant="labelSmall" style={{ color: colors.muted }}>
          Sell
        </Text>
      </View>
      <View onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>{body}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  toolbar: { flexDirection: 'row', alignItems: 'center', gap: 2, marginBottom: 6 },
  range: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 6 },
  flex: { flex: 1 },
  dot: { width: 7, height: 7, borderRadius: 4, marginLeft: 8, marginRight: 4 },
  empty: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 8, alignItems: 'center', justifyContent: 'center', padding: 16 },
});
