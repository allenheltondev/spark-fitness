import { useId, type ReactNode } from 'react';

export interface DisclosureProps {
  title: string;
  /** Short label before the title, such as a position in a list. */
  marker?: string;
  meta?: string;
  open: boolean;
  onToggle: () => void;
  /** Shown while closed. */
  summary?: ReactNode;
  children: ReactNode;
}

/** A card that expands. While closed, a tap anywhere on it opens it. */
export function Disclosure({ title, marker, meta, open, onToggle, summary, children }: DisclosureProps) {
  const id = useId();
  return (
    <div className={open ? 'spark-disclosure spark-disclosure--open' : 'spark-disclosure'}>
      <h2 className="spark-disclosure__heading">
        <button type="button" className="spark-disclosure__toggle" aria-expanded={open} aria-controls={id} onClick={onToggle}>
          {marker && (
            <span className="spark-disclosure__marker" aria-hidden="true">
              {marker}
            </span>
          )}
          <span className="spark-disclosure__title">
            {title}
            {meta && <span className="spark-disclosure__meta">{meta}</span>}
          </span>
          <span className="spark-disclosure__chevron" aria-hidden="true" />
        </button>
      </h2>
      {!open && summary}
      <div id={id} hidden={!open}>
        {open && children}
      </div>
    </div>
  );
}
