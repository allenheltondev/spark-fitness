export type SeriesKind = 'measured' | 'estimated';

/** Shape and line style carry the difference, so it survives without colour. */
export function Marker({ kind, x, y, r }: { kind: SeriesKind; x: number; y: number; r: number }) {
  if (kind === 'measured') return <circle className="spark-chart__marker" data-shape="circle" cx={x} cy={y} r={r} />;
  const d = r * 1.3;
  return <path className="spark-chart__marker" data-shape="diamond" d={`M${x} ${y - d}L${x + d} ${y}L${x} ${y + d}L${x - d} ${y}Z`} />;
}

export const KIND_LABELS: Record<SeriesKind, string> = {
  measured: 'Lifted (measured)',
  estimated: 'Estimated (calculated)',
};
