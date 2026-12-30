export interface NumeralProps {
  value: string | number;
  unit?: string;
  label?: string;
}

/** Large upright figure. Read as one phrase by screen readers. */
export function Numeral({ value, unit, label }: NumeralProps) {
  return (
    <p className="spark-numeral">
      {label && <span className="spark-numeral__label">{label}</span>}
      <span className="spark-numeral__value">{value}</span>
      {unit && <span className="spark-numeral__unit">{unit}</span>}
    </p>
  );
}
