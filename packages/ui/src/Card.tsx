import { useId, type ComponentPropsWithoutRef } from 'react';

export interface CardProps extends ComponentPropsWithoutRef<'section'> {
  /** Heading that also names the region. */
  title?: string;
}

export function Card({ title, className = '', children, ...props }: CardProps) {
  const id = useId();
  const classes = `spark-card ${className}`.trim();
  if (!title) {
    return (
      <div {...props} className={classes}>
        {children}
      </div>
    );
  }
  return (
    <section aria-labelledby={id} {...props} className={classes}>
      <h2 id={id}>{title}</h2>
      {children}
    </section>
  );
}
