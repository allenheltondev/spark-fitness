import './chart.css';
import { Marker, type SeriesKind } from './marks';
import { dayNumber } from './scale';

export interface SparklineProps {
  kind: SeriesKind;
  /** Oldest first. */
  points: readonly { date: string; value: number }[];
}

/** A trend at a glance beside a figure that is already written out, so it is hidden from screen readers. */
export function Sparkline({ kind, points }: SparklineProps) {
  if (points.length < 2) return null;
  const values = points.map(({ value }) => value);
  const low = Math.min(...values);
  const span = Math.max(...values) - low || 1;
  const first = dayNumber(points[0]!.date);
  const days = dayNumber(points.at(-1)!.date) - first || 1;
  const at = points.map(({ date, value }) => ({
    x: 4 + ((dayNumber(date) - first) / days) * 84,
    y: 28 - ((value - low) / span) * 24,
  }));
  const last = at.at(-1)!;
  return (
    <svg className={`spark-sparkline spark-chart--${kind}`} viewBox="0 0 96 32" aria-hidden="true">
      <path className="spark-chart__line" d={at.map(({ x, y }, i) => `${i === 0 ? 'M' : 'L'}${x} ${y}`).join('')} />
      <Marker kind={kind} x={last.x} y={last.y} r={3.5} />
    </svg>
  );
}
