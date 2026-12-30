export interface ProgressBarProps {
  label: string;
  value: number;
  max: number;
  /** Visible and announced value, with units. Defaults to "value of max". */
  valueText?: string;
}

export function ProgressBar({ label, value, max, valueText = `${value} of ${max}` }: ProgressBarProps) {
  const clamped = Math.min(Math.max(value, 0), max);
  return (
    <div className="spark-progress">
      <div className="spark-progress__text" aria-hidden="true">
        <span>{label}</span>
        <span>{valueText}</span>
      </div>
      <div
        className="spark-progress__track"
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={max}
        aria-valuenow={clamped}
        aria-valuetext={valueText}
      >
        <div className="spark-progress__fill" style={{ width: max > 0 ? `${(clamped / max) * 100}%` : 0 }} />
      </div>
    </div>
  );
}
