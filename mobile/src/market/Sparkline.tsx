import Svg, { Path } from 'react-native-svg';

/** A tiny price line for the markets list: no axes, just the shape of the last 24 hours. */
export function Sparkline({ points, width, height, color }: { points: number[]; width: number; height: number; color: string }) {
  if (points.length < 2) return <Svg width={width} height={height} />;
  const low = Math.min(...points);
  const high = Math.max(...points);
  const range = high - low || 1;
  const pad = 2;
  const x = (i: number) => (i / (points.length - 1)) * width;
  const y = (v: number) => pad + (1 - (v - low) / range) * (height - pad * 2);
  // A flat day draws a flat line through the middle rather than along the bottom.
  const d = points.map((v, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${(high === low ? height / 2 : y(v)).toFixed(1)}`).join(' ');
  return (
    <Svg width={width} height={height}>
      <Path d={d} stroke={color} strokeWidth={1.5} fill="none" strokeLinejoin="round" strokeLinecap="round" />
    </Svg>
  );
}
