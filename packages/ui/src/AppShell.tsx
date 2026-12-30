import type { ReactNode, Ref } from 'react';

export interface AppShellProps {
  children: ReactNode;
  /** Bottom navigation. Omit during training. */
  nav?: ReactNode;
  mainRef?: Ref<HTMLElement>;
}

export function AppShell({ children, nav, mainRef }: AppShellProps) {
  return (
    <div className={nav ? 'spark-shell' : 'spark-shell spark-shell--immersive'}>
      <a className="spark-skip" href="#main">
        Skip to content
      </a>
      <main id="main" className="spark-shell__main" tabIndex={-1} ref={mainRef}>
        {children}
      </main>
      {nav}
    </div>
  );
}
