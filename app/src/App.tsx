import { AppShell, BottomNav, type NavItem } from '@spark/ui';
import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { SignInScreen, useAuth } from './auth';
import { CalendarIcon, ProgressIcon, SettingsIcon, TodayIcon } from './icons';
import { forgetMusic, MusicBoundary, MusicContext, type MusicViews } from './musicSlot';
import { createAccounts, OfflineProvider, SyncNotice } from './offline';
import { CalendarScreen } from './screens/CalendarScreen';
import { ProgressScreen } from './screens/ProgressScreen';
import { SettingsScreen } from './screens/SettingsScreen';
import { TodayScreen } from './screens/TodayScreen';
import { TrainScreen } from './screens/TrainScreen';
import { WorkoutScreen } from './screens/WorkoutScreen';
import { TrainingContext } from './training';

// The dynamic import is dead code in production builds, so no playground chunk is emitted.
const Playground = import.meta.env.DEV ? lazy(() => import('./playground/Playground')) : undefined;

// The same for the Spotify prototype in every build without a client ID. vite.config.ts writes the value in.
const loadMusic = import.meta.env.VITE_SPOTIFY_CLIENT_ID ? () => import('./music/Music') : undefined;

export const DESTINATIONS: readonly NavItem[] = [
  { id: '/', label: 'Today', href: '/', icon: <TodayIcon /> },
  { id: '/calendar', label: 'Calendar', href: '/calendar', icon: <CalendarIcon /> },
  { id: '/progress', label: 'Progress', href: '/progress', icon: <ProgressIcon /> },
  { id: '/settings', label: 'Settings', href: '/settings', icon: <SettingsIcon /> },
];

/** Needs `AuthProvider` and `ApiProvider`. `children` adds routes, which later screens and tests use. */
export function App({ children }: { children?: ReactNode }) {
  const { status, subject } = useAuth();
  const previousStatus = useRef(status);

  // The control that was used is gone, so give focus a place in the new view.
  useEffect(() => {
    if (previousStatus.current === status) return;
    previousStatus.current = status;
    document.getElementById('main')?.focus({ preventScroll: true });
  }, [status]);

  if (status === 'signed-out') {
    return (
      <AppShell>
        <SignedOut />
      </AppShell>
    );
  }
  // A different athlete gets a new tree, so no screen state carries over.
  return (
    <OfflineProvider key={subject} subject={subject}>
      <MusicHost subject={subject}>
        <SignedInShell>{children}</SignedInShell>
      </MusicHost>
    </OfflineProvider>
  );
}

/** Music loads beside the app, so that nothing waits for it or fails with it. */
function MusicHost({ subject, children }: { subject: string; children: ReactNode }) {
  const [views, setViews] = useState<MusicViews | null>(null);
  const [Music, setMusic] = useState<Awaited<ReturnType<NonNullable<typeof loadMusic>>>['default']>();
  useEffect(() => {
    // A build without music deletes what an earlier one with it kept.
    if (!loadMusic) forgetMusic().catch(() => {});
    // Without it, training is silent.
    loadMusic?.().then((module) => setMusic(() => module.default), () => {});
  }, []);
  return (
    <MusicContext value={views}>
      {children}
      {Music && (
        <MusicBoundary>
          <Music clientId={import.meta.env.VITE_SPOTIFY_CLIENT_ID as string} subject={subject} onReady={setViews} />
        </MusicBoundary>
      )}
    </MusicContext>
  );
}

/** A session can end without the sign-out dialog. What nobody needs any more goes now. */
function SignedOut() {
  useEffect(() => {
    createAccounts().sweep(null).catch(() => {});
    forgetMusic().catch(() => {});
  }, []);
  return <SignInScreen />;
}

function SignedInShell({ children }: { children?: ReactNode }) {
  const [trainingViews, setTrainingViews] = useState(0);
  const enterTraining = useCallback(() => {
    setTrainingViews((count) => count + 1);
    return () => setTrainingViews((count) => count - 1);
  }, []);
  const { pathname } = useLocation();
  const main = useRef<HTMLElement>(null);
  const previousPath = useRef(pathname);
  const activeId = DESTINATIONS.find(({ id }) =>
    id === '/' ? pathname === '/' : pathname === id || pathname.startsWith(`${id}/`),
  )?.id;

  useEffect(() => {
    const name = DESTINATIONS.find((item) => item.id === activeId)?.label;
    document.title = name ? `${name} · Spark` : 'Spark';
  }, [activeId]);

  // Move screen reader and keyboard users to the new screen, but not on first load.
  useEffect(() => {
    if (previousPath.current === pathname) return;
    previousPath.current = pathname;
    main.current?.focus({ preventScroll: true });
    document.documentElement.scrollTop = 0;
  }, [pathname]);

  return (
    <TrainingContext value={enterTraining}>
      <AppShell
        mainRef={main}
        nav={
          trainingViews === 0 && (
            <BottomNav
              items={DESTINATIONS}
              activeId={activeId}
              renderLink={({ href, children: content, ...props }) => (
                <Link to={href} {...props}>
                  {content}
                </Link>
              )}
            />
          )
        }
      >
        {trainingViews === 0 && (
          <div className="sync-shell">
            <SyncNotice />
          </div>
        )}
        <Suspense fallback={<p role="status">Loading…</p>}>
          <Routes>
            <Route path="/" element={<TodayScreen />} />
            <Route path="/calendar" element={<CalendarScreen />} />
            <Route path="/calendar/workout/:phaseId/:occurrenceId" element={<WorkoutScreen />} />
            <Route path="/train/:sessionId" element={<TrainScreen />} />
            <Route path="/progress" element={<ProgressScreen />} />
            <Route path="/settings/:section?" element={<SettingsScreen />} />
            {Playground && <Route path="/playground" element={<Playground />} />}
            {children}
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
      </AppShell>
    </TrainingContext>
  );
}
