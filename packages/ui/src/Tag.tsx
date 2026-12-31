import type { Energy } from '@spark/domain';
import type { ReactNode } from 'react';

export interface TagProps {
  /** Colours the dot. The text still says what it means. */
  tone?: Energy;
  children: ReactNode;
}

export function Tag({ tone, children }: TagProps) {
  return <span className={tone ? `spark-tag spark-tag--${tone}` : 'spark-tag'}>{children}</span>;
}
