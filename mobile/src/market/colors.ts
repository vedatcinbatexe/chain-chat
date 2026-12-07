import { useTheme } from 'react-native-paper';

export interface MarketColors {
  /** Buys, bids and rising prices. */
  up: string;
  upSoft: string;
  /** Sales, asks and falling prices. */
  down: string;
  downSoft: string;
  /** Hairlines between table rows and around panels. */
  line: string;
  /** Table headers and secondary numbers. */
  muted: string;
  /** Panel background, one step above the screen. */
  panel: string;
}

/** The trading colors: green and red as on every exchange, tuned for the light and dark themes. */
export function useMarketColors(): MarketColors {
  const theme = useTheme();
  return theme.dark
    ? { up: '#2ebd85', upSoft: 'rgba(46,189,133,0.14)', down: '#f6465d', downSoft: 'rgba(246,70,93,0.14)', line: theme.colors.outlineVariant, muted: theme.colors.onSurfaceVariant, panel: theme.colors.elevation.level1 }
    : { up: '#0a8f5c', upSoft: 'rgba(10,143,92,0.10)', down: '#d9304e', downSoft: 'rgba(217,48,78,0.09)', line: theme.colors.outlineVariant, muted: theme.colors.onSurfaceVariant, panel: theme.colors.elevation.level1 };
}

/** Numbers that line up in columns. */
export const NUMERIC = { fontVariant: ['tabular-nums' as const] };
