import type { ReactNode } from 'react';

export interface ScreenProps {
  title: string;
  eyebrow?: ReactNode;
  children?: ReactNode;
}

export function Screen({ title, eyebrow, children }: ScreenProps) {
  return (
    <div className="spark-screen">
      <header>
        <h1>{title}</h1>
        {eyebrow && <p className="spark-screen__eyebrow">{eyebrow}</p>}
      </header>
      {children}
    </div>
  );
}
