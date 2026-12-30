import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { Button } from '../Button';
import './chart.css';
import { KIND_LABELS, Marker, type SeriesKind } from './marks';
import { axisDate, dayNumber, fullDate, valueScale } from './scale';

export interface ChartPoint {
  key: string;
  /** Local date, `YYYY-MM-DD`. */
  date: string;
  value: number;
  /** Already rounded and with its unit, such as `180 lb`. */
  text: string;
  /** Sets this point apart, such as `flagged`. Drawn hollow and read out. */
  note?: string | undefined;
}

export interface LineChartProps {
  /** Such as `Estimated strength`. Names the chart for screen readers. */
  title: string;
  kind: SeriesKind;
  /** Replaces the usual words for the kind, for a figure that is neither a lift nor an estimate of one. */
  kindLabel?: string;
  /** Explains the hollow points in the legend. */
  noteLabel?: string;
  /** Such as `Estimated max (lb)`. */
  axisLabel: string;
  /** Oldest first, at most one per date and session. */
  points: readonly ChartPoint[];
  /** Sessions without a value. The line breaks there; nothing is drawn as zero. */
  gaps?: readonly { date: string; note: string }[];
  /** Whole-number ticks, for reps. */
  integer?: boolean;
  onSelect?: (key: string) => void;
  /** Shown when there is no point at all. */
  empty: ReactNode;
}

const FALLBACK = { width: 340, em: 13 };
/** Half the smallest hit area. */
const HIT = 24;

/** Width of the box and size of its text, so that labels get the room they need at any text size. */
function useMetrics() {
  const ref = useRef<HTMLDivElement>(null);
  const [metrics, setMetrics] = useState(FALLBACK);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const measure = () => {
      const width = element.clientWidth || FALLBACK.width;
      const em = parseFloat(getComputedStyle(element).fontSize) || FALLBACK.em;
      setMetrics((now) => (now.width === width && now.em === em ? now : { width, em }));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  });
  return [ref, metrics] as const;
}

export function LineChart(props: LineChartProps) {
  const { title, points, kind, empty } = props;
  if (points.length === 0) {
    return (
      <div className="spark-chart spark-chart--empty" role="group" aria-label={`${title}: no data`}>
        {empty}
      </div>
    );
  }
  // A new series starts at its latest point.
  return <Plot key={`${title}:${kind}`} {...props} />;
}

function Plot({ title, kind, kindLabel = KIND_LABELS[kind], noteLabel, axisLabel, points, gaps = [], integer, onSelect }: LineChartProps) {
  const [ref, { width, em }] = useMetrics();
  const [active, setActive] = useState<number | null>(null);
  const [table, setTable] = useState(false);
  const nodes = useRef<(SVGGElement | null)[]>([]);
  const summaryId = useId();
  const current = Math.min(active ?? points.length - 1, points.length - 1);

  const scale = valueScale(points.map((point) => point.value), integer);
  const char = em * 0.6;
  const height = Math.round(Math.max(210, em * 15));
  const left = Math.ceil(Math.max(...scale.ticks.map((tick) => String(tick).length)) * char + em * 0.6);
  const right = HIT / 2 + 4;
  const top = Math.round(em * 2.4);
  // The latest label goes on the side the line does not come from. Under a low point it needs room above the dates.
  const latest = points.at(-1)!;
  const below = (points.at(-2)?.value ?? -Infinity) > latest.value;
  const low = ((latest.value - scale.min) / (scale.max - scale.min)) * (height - top - em * 2) < em * 2;
  const bottom = Math.round(em * (below && low ? 3.7 : 2));
  const plotWidth = Math.max(40, width - left - right);
  const plotHeight = height - top - bottom;

  const days = [...points, ...gaps].map(({ date }) => dayNumber(date));
  const first = Math.min(...days);
  const last = Math.max(...days);
  // A lone date sits in the middle. The inset keeps end markers off the axis.
  const inset = Math.min(HIT / 2, plotWidth / 8);
  const x = (date: string) =>
    left + (last === first ? plotWidth / 2 : inset + ((dayNumber(date) - first) / (last - first)) * (plotWidth - 2 * inset));
  const y = (value: number) => top + plotHeight - ((value - scale.min) / (scale.max - scale.min)) * plotHeight;

  const segments: ChartPoint[][] = [];
  points.forEach((point, i) => {
    const previous = points[i - 1];
    const broken = previous && gaps.some(({ date }) => date > previous.date && date < point.date);
    if (!previous || broken) segments.push([point]);
    else segments.at(-1)!.push(point);
  });

  // First and last date, and the middle one when there is room.
  const dates = [...new Set([...points, ...gaps].map(({ date }) => date))].sort();
  const ends = dates.length === 1 ? dates : [dates[0]!, dates.at(-1)!];
  const labelWidth = Math.max(...ends.map((date) => axisDate(date).length)) * char;
  const middle = dates.find((date) => {
    const at = x(date);
    return at - x(dates[0]!) > labelWidth * 1.7 && x(dates.at(-1)!) - at > labelWidth * 1.7;
  });
  const xTicks = middle ? [ends[0]!, middle, ends[1]!] : ends;
  const anchor = (date: string) => {
    if (x(date) - labelWidth / 2 < 0) return 'start';
    return x(date) + labelWidth / 2 > width ? 'end' : 'middle';
  };
  const tickX = (date: string) => ({ start: Math.max(0, x(date) - HIT / 2), end: Math.min(width, x(date) + HIT / 2), middle: x(date) })[anchor(date)];

  const move = (event: KeyboardEvent, index: number) => {
    const next = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: points.length - 1 }[event.key];
    if (next !== undefined) {
      event.preventDefault();
      const to = Math.max(0, Math.min(points.length - 1, next));
      setActive(to);
      nodes.current[to]?.focus();
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onSelect?.(points[index]!.key);
    }
  };

  /** The point under or closest to the pointer, because neighbours' hit areas can overlap. */
  const nearest = (event: MouseEvent<SVGSVGElement>): number | null => {
    const box = event.currentTarget.getBoundingClientRect();
    if (box.width === 0) {
      const index = (event.target as Element).closest('[data-index]')?.getAttribute('data-index');
      return index == null ? null : Number(index);
    }
    const px = ((event.clientX - box.left) * width) / box.width;
    const py = ((event.clientY - box.top) * height) / box.height;
    let best: { index: number; distance: number } | null = null;
    points.forEach((point, index) => {
      // Across counts more than up and down: a finger picks a date.
      const distance = Math.hypot(x(point.date) - px, (y(point.value) - py) / 3);
      if (!best || distance < best.distance) best = { index, distance };
    });
    const found = best as { index: number; distance: number } | null;
    return found && found.distance <= HIT * 2 ? found.index : null;
  };

  const shown = points[current]!;
  // Large text can leave no room beside the axis. The readout below the plot gives the same value.
  const labelFits = points.length === 1 || latest.text.length * char <= Math.min(width - 2, x(latest.date) + HIT / 2) - left;
  // Centred over a lone point, but inside the plot when a gap pushes the point to one side.
  const half = (latest.text.length * char) / 2;
  const loneLabel = half * 2 > width ? x(latest.date) : Math.max(half, Math.min(width - half, x(latest.date)));
  const summary =
    points.length === 1
      ? `${title}: one value, ${latest.text} on ${fullDate(latest.date)}.`
      : `${title}: ${points.length} values from ${fullDate(points[0]!.date)} to ${fullDate(latest.date)}. Latest ${latest.text}.`;

  return (
    <figure className={`spark-chart spark-chart--${kind}`}>
      <figcaption className="spark-chart__head">
        <span className="spark-chart__axis-title">{axisLabel}</span>
        <span className="spark-chart__legend">
          <svg width="28" height="14" aria-hidden="true">
            <path className="spark-chart__line" d="M0 7H28" />
            <Marker kind={kind} x={14} y={7} r={4} />
          </svg>
          {kindLabel}
        </span>
        {noteLabel && points.some(({ note }) => note) && (
          <span className="spark-chart__legend spark-chart__point--noted">
            <svg width="14" height="14" aria-hidden="true">
              <Marker kind={kind} x={7} y={7} r={4} />
            </svg>
            {noteLabel}
          </span>
        )}
        {gaps.length > 0 && <span className="spark-chart__legend">× No value that day; the line breaks</span>}
      </figcaption>
      <div className="spark-chart__plot" ref={ref}>
        <svg
          width="100%"
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          role="group"
          aria-label={`${title} chart`}
          aria-describedby={summaryId}
          onClick={(event) => {
            const index = nearest(event);
            if (index === null) return;
            setActive(index);
            onSelect?.(points[index]!.key);
          }}
          onPointerMove={(event) => {
            const index = nearest(event);
            if (index !== null) setActive(index);
          }}
        >
          <g aria-hidden="true">
            {scale.ticks.map((tick) => (
              <g key={tick}>
                <line className="spark-chart__grid" x1={left} x2={width - 2} y1={y(tick)} y2={y(tick)} />
                <text className="spark-chart__tick" x={left - em * 0.4} y={y(tick)} dy="0.35em" textAnchor="end">
                  {tick}
                </text>
              </g>
            ))}
            {xTicks.map((date) => (
              <text key={date} className="spark-chart__tick" x={tickX(date)} y={height - em * 0.4} textAnchor={anchor(date)}>
                {axisDate(date)}
              </text>
            ))}
            {gaps.map(({ date }, i) => (
              <text key={`${date}-${i}`} className="spark-chart__gap" x={x(date)} y={top + plotHeight} textAnchor="middle">
                ×
              </text>
            ))}
            {active !== null && points.length > 1 && (
              <line className="spark-chart__crosshair" x1={x(shown.date)} x2={x(shown.date)} y1={top} y2={top + plotHeight} />
            )}
            {segments
              .filter((segment) => segment.length > 1)
              .map((segment) => (
                <path
                  key={segment[0]!.key}
                  className="spark-chart__line"
                  d={segment.map((point, i) => `${i === 0 ? 'M' : 'L'}${x(point.date)} ${y(point.value)}`).join('')}
                />
              ))}
          </g>
          {points.map((point, i) => (
            <g
              key={point.key}
              ref={(node) => {
                nodes.current[i] = node;
              }}
              className={point.note ? 'spark-chart__point spark-chart__point--noted' : 'spark-chart__point'}
              data-index={i}
              role="button"
              tabIndex={i === current ? 0 : -1}
              aria-label={`${fullDate(point.date)}: ${point.text}, ${kindLabel === KIND_LABELS[kind] ? (kind === 'estimated' ? 'estimated' : 'lifted') : kindLabel.toLowerCase()}${point.note ? `, ${point.note}` : ''}${onSelect ? '. Show sets' : ''}`}
              onFocus={() => setActive(i)}
              onKeyDown={(event) => move(event, i)}
            >
              <rect className="spark-chart__hit" x={x(point.date) - HIT} y={y(point.value) - HIT} width={HIT * 2} height={HIT * 2} />
              <circle className="spark-chart__ring" cx={x(point.date)} cy={y(point.value)} r={12} />
              <Marker kind={kind} x={x(point.date)} y={y(point.value)} r={i === current ? 6 : 5} />
            </g>
          ))}
          {labelFits && (
            <text
              className="spark-chart__label"
              aria-hidden="true"
              x={points.length === 1 ? loneLabel : Math.min(width - 2, x(latest.date) + HIT / 2)}
              y={below ? y(latest.value) + em * 1.9 : Math.max(em * 1.1, y(latest.value) - em)}
              textAnchor={points.length === 1 ? 'middle' : 'end'}
            >
              {latest.text}
            </text>
          )}
        </svg>
      </div>
      <p id={summaryId} className="spark-visually-hidden">
        {summary}
      </p>
      <p className="spark-chart__readout" aria-live="polite">
        <strong>{shown.text}</strong>
        <span>
          {fullDate(shown.date)}
          {shown.note && ` · ${shown.note}`}
        </span>
      </p>
      <Button variant="quiet" aria-pressed={table} onClick={() => setTable(!table)}>
        {table ? 'Hide table' : 'Show as table'}
      </Button>
      <ChartTable title={title} kindLabel={kindLabel} points={points} gaps={gaps} visible={table} {...(onSelect && { onSelect })} />
    </figure>
  );
}

/** Every value in text. Read by screen readers whether or not it is shown. */
function ChartTable({
  title,
  kindLabel,
  points,
  gaps,
  visible,
  onSelect,
}: Pick<LineChartProps, 'title' | 'points' | 'onSelect'> & {
  kindLabel: string;
  gaps: NonNullable<LineChartProps['gaps']>;
  visible: boolean;
}) {
  const rows = [
    ...points.map((point) => ({ key: point.key, date: point.date, text: point.note ? `${point.text}, ${point.note}` : point.text, point: true })),
    ...gaps.map((gap, i) => ({ key: `gap-${i}`, date: gap.date, text: `No value: ${gap.note}`, point: false })),
  ].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return (
    <div className={visible ? 'spark-chart__table' : 'spark-visually-hidden'}>
      <table>
        <caption>
          {title}, {kindLabel.toLowerCase()}
        </caption>
        <thead>
          <tr>
            <th scope="col">Date</th>
            <th scope="col">Value</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key}>
              <th scope="row">{fullDate(row.date)}</th>
              <td>
                {visible && row.point && onSelect ? (
                  <button type="button" onClick={() => onSelect(row.key)} aria-label={`${row.text}, sets from ${fullDate(row.date)}`}>
                    {row.text}
                  </button>
                ) : (
                  row.text
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
