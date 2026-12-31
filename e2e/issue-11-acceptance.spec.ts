import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import type { Phase, PhaseDraft, PhaseEvaluation, PublishedPhase, SessionView, WorkoutExceptions } from '@spark/domain';
import { API_URL, connectCoach, draftFor, MCP_URL, mcpStatus, otherThan, withBench, World, type Athlete, type Coach, type Phone } from './issue-11-world';
import { openSection } from './settings-nav';

// One story in order, told by two athletes and their coaches at once.
test.describe.configure({ mode: 'serial' });

const MONDAY = '2030-03-11T15:00:00.000Z';
const world = new World();
const coaches = new Map<Athlete, Coach>();
const coachOf = (athlete: Athlete) => coaches.get(athlete)!;

test.beforeAll(async ({ browser }) => {
  test.setTimeout(90_000);
  await world.open(browser, MONDAY);
});
test.afterAll(async () => {
  await Promise.all([...coaches.values()].map(({ client }) => client.close()));
  await world.close();
});

/** Exact, so that it cannot match a longer name on the screen being left. */
const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' });
const h1 = (page: Page, name: string) => page.getByRole('heading', { level: 1, name, exact: true });
const region = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
const link = (page: Page, name: string) => page.getByRole('link', { name, exact: true });
const restTimer = (page: Page) => page.getByRole('timer', { name: 'Rest left', exact: true });
const sessionId = (page: Page) => new URL(page.url()).pathname.split('/')[2]!;

async function shot({ page, athlete }: Phone, name: string) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  // Both phones are checked. One set of pictures is enough.
  if (athlete.name === 'Aurora') await page.screenshot({ path: `docs/evidence/issue-11/${name}.png`, animations: 'disabled' });
}

/** Runs one part of the story on each phone. */
async function each(run: (phone: Phone, coach: Coach) => Promise<void>) {
  for (const phone of world.phones) await test.step(phone.athlete.name, () => run(phone, coachOf(phone.athlete)));
}

async function createKey(page: Page, label: string, scopes: readonly string[], life = '90 days') {
  const card = region(page, 'MCP keys');
  const form = card.getByRole('form', { name: 'Create a key', exact: true });
  await form.getByLabel('Name', { exact: true }).fill(label);
  for (const scope of scopes) await form.getByRole('checkbox', { name: scope, exact: true }).check();
  await form.getByLabel('Expires after', { exact: true }).selectOption({ label: life });
  await button(page, 'Create key').tap();
  const panel = card.getByRole('group', { name: 'Copy your new key now', exact: true });
  const key = (await panel.locator('code').textContent())!;
  await panel.getByRole('button', { name: 'Done', exact: true }).tap();
  return key;
}

/** Every request of the coach that changes something carries the same ID for both athletes. */
const change = (operationId: string, expectedRevision: number) => ({ operationId, expectedRevision });
const strip = ({ revision: _, updatedAt: __, ...draft }: Phase): PhaseDraft => draft;

test('a new athlete sets up, makes a key, and the coach publishes two weeks after a dry run', async () => {
  test.setTimeout(60_000);
  await each(async (phone) => {
    const { page, athlete } = phone;
    await page.goto(`${new URL(MCP_URL).origin}/settings`);
    await button(page, `Continue as ${athlete.name}`).tap();
    await openSection(page, 'Units and time zone');
    const units = region(page, 'Units and time zone');
    await units.getByLabel('Time zone', { exact: true }).fill(athlete.timeZone);
    await units.getByRole('radio', { name: athlete.unit === 'lb' ? 'Pounds (lb)' : 'Kilograms (kg)', exact: true }).check();
    await button(page, 'Save units').tap();
    await expect(units.getByRole('status')).toHaveText('Saved');

    await openSection(page, 'Body weight and measurements');
    const measurements = region(page, 'Body weight and measurements');
    await measurements.getByLabel('Body weight', { exact: true }).fill(String(athlete.bodyWeight));
    await button(page, 'Add entry').tap();
    await expect(measurements.getByRole('listitem')).toContainText(`${athlete.bodyWeight} ${athlete.unit}`);

    await openSection(page, 'MCP keys');
    await expect(region(page, 'MCP keys').getByText(MCP_URL, { exact: true })).toBeVisible();
    coaches.set(athlete, await connectCoach(await createKey(page, 'Synthetic coach', ['Change plans', 'See private details'])));
  });

  await each(async (phone, coach) => {
    const { page, athlete } = phone;
    const protocol = await coach.client.readResource({ uri: 'spark://coach/protocol' });
    expect(protocol.contents[0]).toMatchObject({ text: await readFile('COACH.md', 'utf8') });
    const before = await coach.call<{ profile: { revision: number }; flags: { code: string }[]; activePhase: null }>('get_coaching_brief');
    expect(before.activePhase).toBeNull();
    expect(before.flags.map(({ code }) => code)).toContain('no_active_phase');

    // What the athlete told the coach goes into the profile, so that plans fit the equipment.
    const { revision, updatedAt: _, ...profile } = before.profile as { revision: number; updatedAt?: string };
    const plates = (athlete.unit === 'lb' ? [45, 25, 10, 5, 2.5] : [20, 15, 10, 5, 2.5, 1.25]).map((weight) => ({ weight, pairs: 2 }));
    const { unit } = athlete;
    await coach.call('update_profile', {
      profile: {
        ...profile,
        equipment: [
          { equipment: 'barbell', loading: { type: 'plates', unit, bar: unit === 'lb' ? 45 : 20, plates } },
          { equipment: 'rack' },
          { equipment: 'bench' },
          { equipment: 'dumbbells', loading: { type: 'steps', unit, min: 2, max: 80, step: 1 } },
        ],
        goals: `Fictional goal of ${athlete.name}`,
      },
      ...change('coach-profile', revision),
    });

    const draft = draftFor(athlete);
    const stored = await world.everything(athlete);
    const preview = await coach.call<PhaseEvaluation>('evaluate_workout', { phase: draft, expectedRevision: 0 });
    expect(preview).toMatchObject({ valid: true, issues: [], summary: { added: { length: 5 } } });
    expect(preview.diagnostics!.filter(({ severity }) => severity === 'error')).toEqual([]);
    expect(await world.everything(athlete)).toBe(stored);

    const request = { phase: draft, ...change('coach-publish', 0) };
    const published = await coach.raw('publish_phase', request);
    expect(published.structuredContent).toMatchObject({ revision: 1 } satisfies Partial<PublishedPhase>);
    // The answer was lost and the assistant asks again. Then another one, late, tries to create it too.
    const once = await world.everything(athlete);
    expect(await coach.raw('publish_phase', request)).toEqual(published);
    expect(await coach.refused('publish_phase', { ...request, operationId: 'coach-late' })).toMatchObject({ code: 'revision_conflict', currentRevision: 1 });
    expect(await world.everything(athlete)).toBe(once);

    await link(page, 'Today').tap();
    await expect(page.getByText(athlete.phaseName)).toBeVisible();
    await expect(page.getByText(otherThan(athlete).phaseName)).toHaveCount(0);
    await button(page, 'Expand all').tap();
    await expect(page.getByText(`5 reps · ${athlete.bench} ${athlete.unit}`).first()).toBeVisible();
    await page.evaluate(() => window.scrollTo(0, 0));
    await shot(phone, 'today-published');
  });
});

/** What the phone has not sent, by database. */
const queues = (page: Page) =>
  page.evaluate(async () => {
    const all: Record<string, { operationId: string }[]> = {};
    for (const { name } of await indexedDB.databases()) {
      const db = await new Promise<IDBDatabase>((resolve) => {
        const open = indexedDB.open(name!);
        open.onsuccess = () => resolve(open.result);
      });
      all[name!] = await new Promise((resolve) => {
        const entries = db.transaction('queue').objectStore('queue').getAll();
        entries.onsuccess = () => resolve(entries.result as { operationId: string }[]);
      });
      db.close();
    }
    return all;
  });
const unsent = async (page: Page) => Object.values(await queues(page)).flat().length;
const synced = (page: Page) => expect.poll(() => unsent(page)).toBe(0);

/** Today's workout is on the phone and the service worker serves the app. */
async function readyForOffline(page: Page) {
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) {
      await new Promise((resolve) => navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true }));
    }
  });
}
/** The app is closed and opened again at the same place. */
async function restart(phone: Phone) {
  const url = phone.page.url();
  await phone.page.close();
  phone.page = await phone.context.newPage();
  await phone.page.goto(url);
}

/** Session views of both athletes on Monday, once everything arrived. */
const monday = new Map<Athlete, { id: string; view: SessionView }>();
const operations = new Map<Athlete, string[]>();

test('they train a superset offline, correct a rep and restart, while the coach edits the plan', async () => {
  test.setTimeout(60_000);
  await each(async ({ page }) => {
    await readyForOffline(page);
    await button(page, 'Start workout').tap();
    await expect(h1(page, 'Back squat')).toBeVisible();
    await world.advance(40);
    await button(page, 'Nailed it').tap();
    await expect(restTimer(page)).toBeVisible();
    // Wait for the answers first: a request in flight would time out as the clock jumps.
    await synced(page);
    await world.advance(130);
    await button(page, 'Nailed it').tap();
    await synced(page);
    await world.advance(90);
    await expect(h1(page, 'Bench and row')).toBeVisible();
    await synced(page);
  });
  await world.disconnect();
  await each(async (phone) => {
    await button(phone.page, 'Nailed it').tap();
    await expect(h1(phone.page, 'Switch moves')).toBeVisible();
  });

  await each(async ({ athlete, page }, coach) => {
    // The coach knows two sets. The rest is unknown, not missed.
    const { sessions } = await coach.call<{ sessions: WorkoutExceptions[] }>('get_workout_exceptions', { sessionId: sessionId(page) });
    expect(sessions).toMatchObject([{ session: { status: 'active' }, exceptions: [], unloggedTargetIds: ['bench-1', 'row-1', 'bench-2', 'row-2'] }]);

    // The workout under way is out of reach. Tomorrow's is not.
    const heavier = withBench(draftFor(athlete), athlete.bench + 20);
    const today = { phaseId: 'phase-1', changes: [{ occurrenceId: 'day-1', workout: heavier.workouts[0] }] };
    expect(await coach.refused('update_workouts', { ...today, ...change('coach-too-late', 1) })).toMatchObject({
      code: 'validation_failed',
      issues: [{ path: 'changes[0].occurrenceId', code: 'session_started' }],
    });
    const published = await coach.call<PublishedPhase>('publish_phase', { phase: heavier, ...change('coach-heavier', 1) });
    expect(published).toMatchObject({ revision: 2, issues: [{ code: 'started_session_kept', path: 'schedule[0]' }] });
    expect(published.summary.preserved).toMatchObject([{ id: 'day-1', reason: 'started' }]);
    const move = { phaseId: 'phase-1', occurrenceId: 'day-2', toDate: '2030-03-13', reason: 'Fictional trip', ...change('coach-move', 2) };
    const moved = await coach.raw('reschedule_workout', move);
    expect(moved.structuredContent).toMatchObject({ workout: { date: '2030-03-13', phaseRevision: 3 } });
    expect(await coach.raw('reschedule_workout', move)).toEqual(moved);
  });

  await each(async (phone) => {
    const { page, athlete } = phone;
    await button(page, 'Plan').tap();
    await button(page, `Correct Bench press, round 1. Logged 5 reps · ${athlete.bench} ${athlete.unit}`).tap();
    await button(page, 'Reps: 1 less').tap();
    await button(page, 'Save correction').tap();
    await button(page, 'Back to workout').tap();
    await expect(page.getByText('Offline — saved on this phone')).toBeVisible();
    await shot(phone, 'offline-correction');
  });
  const left = await restTimer(world.phones[0]!.page).textContent();
  for (const phone of world.phones) await restart(phone);
  await each(async ({ page }) => {
    await expect(h1(page, 'Switch moves')).toBeVisible();
    await expect(restTimer(page)).toHaveText(left!);
  });
  await world.advance(30);
  for (const set of ['row-1', 'bench-2', 'row-2']) {
    await each(async ({ page }) => button(page, 'Nailed it').tap());
    if (set !== 'row-2') await world.advance(120);
  }
  await each(async (phone) => {
    const { page, athlete } = phone;
    await expect(h1(page, 'Squat and press')).toBeVisible();
    await expect(region(page, 'Different from plan')).toContainText('Bench press, round 1');
    await expect(region(page, 'Different from plan')).toContainText('4 reps, planned 5');
    await expect(page.getByText(/changes are not sent yet\./)).toBeVisible();
    await shot(phone, 'offline-recap');
    operations.set(athlete, Object.values(await queues(page)).flat().map(({ operationId }) => operationId));
  });
});

test('both queues go out at once, every answer is lost once, and each set keeps one effective result', async () => {
  // The phones used the same IDs for everything. Only the credential tells the requests apart.
  const [aurora, borealis] = [...operations.values()];
  expect(aurora!.length).toBeGreaterThanOrEqual(6);
  expect(borealis).toEqual(aurora);
  expect(sessionId(world.phones[1]!.page)).toBe(sessionId(world.phones[0]!.page));

  await world.reconnect({ losingAnswers: true });
  await expect
    .poll(async () => {
      await world.advance(3);
      return Promise.all(world.phones.map(({ page }) => unsent(page)));
    }, { timeout: 20_000 })
    .toEqual([0, 0]);
  expect(world.lostAnswers).toBeGreaterThanOrEqual(2 * aurora!.length);
  await world.reconnect();

  await each(async ({ page, athlete }) => {
    await page.reload();
    await expect(region(page, 'Different from plan')).toContainText('4 reps, planned 5');
    await expect(page.getByText(/not sent yet|was not saved|changed on another device/)).toHaveCount(0);

    const id = sessionId(page);
    const view = await world.read<SessionView>(athlete, `/sessions/${id}?revisions=true`);
    monday.set(athlete, { id, view });
    expect(view.session).toMatchObject({ status: 'completed', localDate: '2030-03-11', source: { phaseRevision: 1 } });
    expect(view.session.prescription).toEqual(draftFor(athlete).workouts[0]);
    expect(view.results).toHaveLength(6);
    expect(view.setRevisions).toEqual({ 'squat-1': 1, 'squat-2': 1, 'bench-1': 2, 'row-1': 1, 'bench-2': 1, 'row-2': 1 });
  });
});

interface Figure {
  status: string;
  value: number | null;
  display: { text: string } | null;
}
interface Summary {
  exceptions: Figure;
  adherence: Figure;
  exercises: { exercise: { id: string }; latest: Figure; best: { performance: { display: string } } | null; latestEstimate: Figure; bestEstimate: Figure }[];
}
const BENCH = 'bench.flat.barbell';
const estimateOf = async (coach: Coach) =>
  (await coach.call<{ latestEstimate: Figure }>('get_exercise_analytics', { exercise: BENCH })).latestEstimate;

/** The app's figures and the coach's, from the same moment. */
async function sameFigures(athlete: Athlete, coach: Coach): Promise<Summary> {
  const theirs = await coach.call<Summary>('get_progress_summary');
  const { exceptions, adherence, exercises } = await world.read<Summary>(athlete, '/progress');
  expect({ exceptions, adherence, exercises }).toEqual({
    exceptions: theirs.exceptions,
    adherence: theirs.adherence,
    exercises: theirs.exercises,
  });
  return theirs;
}

test('the coach reads what the app shows, and one late correction moves both', async () => {
  await each(async (phone, coach) => {
    const { page, athlete } = phone;
    const { id, view } = monday.get(athlete)!;
    const { sessions } = await coach.call<{ sessions: WorkoutExceptions[] }>('get_workout_exceptions');
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({ session: { id, status: 'completed' }, unloggedTargetIds: [] });
    expect(sessions[0]!.exceptions).toMatchObject([
      { targetId: 'bench-1', target: { reps: 5 }, result: { reps: 4, revision: 2 }, differences: [{ kind: 'reps', planned: 5, actual: 4 }] },
    ]);
    const { workouts } = await coach.call<{ workouts: { sessionView: SessionView }[] }>('get_workout', { phaseId: 'phase-1', occurrenceId: 'day-1' });
    const { revisions, ...current } = view;
    expect(workouts[0]!.sessionView).toEqual(current);
    expect(revisions!.filter(({ targetId }) => targetId === 'bench-1').map(({ reps }) => reps)).toEqual([5, 4]);

    // Nobody said how hard it was, so there is no estimate, and the coach has to ask.
    expect((await sameFigures(athlete, coach)).exceptions.value).toMatchObject({ exceptions: 1 });
    expect((await estimateOf(coach)).status).toBe('insufficient');
    await button(page, 'Expand all').tap();
    await button(page, `Correct Bench press, round 1. Logged 4 reps · ${athlete.bench} ${athlete.unit}`).tap();
    await button(page, 'Hard').tap();
    await button(page, 'Save correction').tap();
    await synced(page);

    const estimate = await estimateOf(coach);
    expect(estimate.value).toBeCloseTo(athlete.bench * (1 + 4 / 30));
    const { exercises } = await sameFigures(athlete, coach);
    const bench = exercises.find(({ exercise }) => exercise.id === BENCH)!;
    await button(page, 'Done').tap();
    await link(page, 'Progress').tap();
    const lift = region(page, 'Key lifts').getByRole('link', { name: /^Bench press/ });
    await expect(lift).toContainText(`Latest estimate ${estimate.display!.text}`);
    await expect(lift).toContainText(`Best lifted ${bench.best!.performance.display}`);
    await shot(phone, 'progress-after-correction');

    // One session is no trend, and the tool says so.
    const { exercise } = await coach.call<{ exercise: { strength: { trend: Figure; forecast: Figure } } }>('get_trends', { exercise: BENCH });
    expect([exercise.strength.trend.status, exercise.strength.forecast.status]).toEqual(['insufficient', 'insufficient']);
  });
});

const lighter = new Map<Athlete, number>();
const openDay = async (page: Page, date: string) => {
  await link(page, 'Calendar').tap();
  await page.locator(`[data-date="${date}"]`).tap();
  await expect(h1(page, 'Squat and press')).toBeVisible();
};

test('neither side overwrites the other: the athlete moves a day, the coach revises, both reread', async () => {
  await each(async (phone, coach) => {
    const { page, athlete } = phone;
    const { phase: known } = await coach.call<{ phase: Phase }>('get_phase', { phaseId: 'phase-1' });
    expect(known.revision).toBe(3);

    await openDay(page, '2030-03-14');
    await button(page, 'Move').tap();
    await page.getByRole('button', { name: /^Fri, Mar 15/ }).tap();
    await button(page, 'Move to Fri, Mar 15').tap();
    await expect(page.getByRole('status').filter({ hasText: 'Moved to Fri, Mar 15.' })).toBeVisible();

    // What the miss suggests, in a load this athlete's plates can make.
    const scheme = { exercise: BENCH, sets: 2, reps: 5, restSeconds: 90, targetRpe: 8 };
    const { candidates } = await coach.call<{ candidates: { candidate: Figure }[] }>('get_target_weights', { requests: [scheme] });
    const load = candidates[0]!.candidate.value!;
    expect(load).toBeLessThan(athlete.bench);
    lighter.set(athlete, load);

    const stale = { phase: withBench(strip(known), load), ...change('coach-lighter', known.revision) };
    const before = await world.everything(athlete);
    expect(await coach.refused('publish_phase', stale)).toMatchObject({ code: 'revision_conflict', currentRevision: 4 });
    expect(await world.everything(athlete)).toBe(before);
    // Even at the right revision, an old draft cannot undo the move.
    const preview = await coach.call<PhaseEvaluation>('evaluate_workout', { phase: stale.phase, expectedRevision: 4 });
    expect(preview.issues.map(({ code }) => code)).toEqual(['started_session_kept', 'athlete_change_kept']);

    // The athlete looks at a day that the coach is about to change.
    await openDay(page, '2030-03-18');
    await expect(page.getByText(`${athlete.bench + 20} ${athlete.unit}`).first()).toBeVisible();
    const { phase: latest } = await coach.call<{ phase: Phase }>('get_phase', { phaseId: 'phase-1' });
    expect(latest.exceptions).toMatchObject([
      { occurrenceId: 'day-2', by: 'coach', toDate: '2030-03-13' },
      { occurrenceId: 'day-3', by: 'athlete', toDate: '2030-03-15' },
    ]);
    const published = await coach.call<PublishedPhase>('publish_phase', {
      phase: withBench(strip(latest), load),
      ...change('coach-reconciled', latest.revision),
    });
    expect(published.revision).toBe(5);
    expect(published.summary.updated.map(({ id }) => id)).toEqual(['day-2', 'day-3', 'day-4', 'day-5']);

    await button(page, 'Skip').tap();
    await expect(page.getByRole('alert')).toContainText('The plan changed while you were looking, so nothing was saved.');
    await expect(page.getByText(`${load} ${athlete.unit}`).first()).toBeVisible();
    await shot(phone, 'stale-edit-refused');
    expect((await coach.call<{ phase: Phase }>('get_phase', { phaseId: 'phase-1' })).phase.revision).toBe(5);

    await openDay(page, '2030-03-13');
    await expect(page.getByText('Moved from Tue, Mar 12')).toBeVisible();
    await expect(page.getByText(`${load} ${athlete.unit}`).first()).toBeVisible();
    await shot(phone, 'revised-workout');

    // Monday is history, whatever the plan says now.
    await openDay(page, '2030-03-11');
    await expect(page.getByText(`${athlete.bench} ${athlete.unit}`).first()).toBeVisible();
    await expect(page.getByText(`${load} ${athlete.unit}`)).toHaveCount(0);
    const { id, view } = monday.get(athlete)!;
    expect((await world.read<SessionView>(athlete, `/sessions/${id}`)).session).toEqual(view.session);
  });
});

test('a workout begun offline keeps the version on the phone, and races Monday’s', async () => {
  test.setTimeout(60_000);
  await world.goTo('2030-03-13T15:00:00.000Z');
  await each(async ({ page }) => {
    await page.goto(new URL(MCP_URL).origin);
    await expect(button(page, 'Start workout')).toBeVisible();
    await page.waitForLoadState('networkidle');
  });
  await world.disconnect();
  await each(async ({ athlete }, coach) => {
    // Nobody can know yet that the athlete is about to begin.
    const { phase } = await coach.call<{ phase: Phase }>('get_phase', { phaseId: 'phase-1' });
    const workout = withBench(strip(phase), 2 * athlete.bench).workouts.at(-1)!;
    const changes = [{ occurrenceId: 'day-2', workout: { ...workout, id: 'workout-late', name: 'Too late' } }];
    expect(await coach.call('update_workouts', { phaseId: 'phase-1', changes, ...change('coach-late-change', 5) })).toMatchObject({ revision: 6 });
  });
  await each(async ({ page }) => {
    await button(page, 'Start workout').tap();
    await expect(page.getByTestId('ghost-lead')).toHaveText('Even');
  });
  await world.advance(30);
  await each(async ({ page }) => button(page, 'Nailed it').tap());
  await world.advance(100);
  await each(async (phone) => {
    await shot(phone, 'ghost-race');
    await button(phone.page, 'Nailed it').tap();
  });
  for (const phone of world.phones) await restart(phone);
  for (const _ of ['bench-1', 'row-1', 'bench-2', 'row-2']) {
    await world.advance(120);
    await each(async ({ page }) => button(page, 'Nailed it').tap());
  }
  await each(async (phone) => {
    await expect(region(phone.page, 'Everything logged went to plan')).toBeVisible();
    await expect(region(phone.page, 'Ghost races')).toContainText('2:10 · New best by 0:40');
    await shot(phone, 'recap-ghost');
  });
  await world.reconnect();
  await each(async (phone, coach) => {
    const { page, athlete } = phone;
    await synced(page);
    const { sessions } = await coach.call<{ sessions: WorkoutExceptions[] }>('get_workout_exceptions', { sessionId: sessionId(page) });
    expect(sessions).toMatchObject([{ session: { status: 'completed' }, exceptions: [], unloggedTargetIds: [] }]);
    const { session } = await world.read<SessionView>(athlete, `/sessions/${sessionId(page)}`);
    expect(session.source).toEqual({ phaseId: 'phase-1', occurrenceId: 'day-2', phaseRevision: 5 });
    expect(session.prescription).toEqual(withBench(draftFor(athlete), lighter.get(athlete)!).workouts[0]);
    await button(page, 'Done').tap();
    await link(page, 'Calendar').tap();
    await page.locator('[data-date="2030-03-13"]').tap();
    // The day shows what was trained. The coach's draft keeps the later version.
    await expect(h1(page, 'Squat and press')).toBeVisible();
    await expect(page.getByText(`2 × 5 reps · ${lighter.get(athlete)!} ${athlete.unit}`)).toBeVisible();
    await expect(page.getByText(`${2 * athlete.bench} ${athlete.unit}`)).toHaveCount(0);
    await shot(phone, 'day-as-trained');
    const { workouts } = await coach.call<{ workouts: { workout: object; sessionView: SessionView }[] }>('get_workout', { phaseId: 'phase-1', occurrenceId: 'day-2' });
    expect(workouts[0]!.workout).toEqual(session.prescription);
    const { phase } = await coach.call<{ phase: Phase }>('get_phase', { phaseId: 'phase-1' });
    expect(phase.workouts.map(({ name }) => name)).toContain('Too late');
  });

  // Two days in: Monday is still what it was, apart from the effort added on purpose.
  await each(async ({ athlete }) => {
    const { id, view } = monday.get(athlete)!;
    const now = await world.read<SessionView>(athlete, `/sessions/${id}?revisions=true`);
    expect(now.session).toEqual(view.session);
    expect(now.revisions!.slice(0, view.revisions!.length)).toHaveLength(view.revisions!.length);
    for (const observed of view.revisions!) expect(now.revisions).toContainEqual(observed);
  });
});

test('neither athlete, coach nor key reaches the other', async () => {
  const [aurora, borealis] = world.phones.map(({ athlete }) => athlete) as [Athlete, Athlete];
  // The same IDs everywhere, so each answer below could have been the other's.
  const ids = async (athlete: Athlete) => (await world.read<{ items: { id: string }[] }>(athlete, '/sessions')).items.map(({ id }) => id);
  expect(await ids(aurora)).toHaveLength(2);
  expect(await ids(borealis)).toEqual(await ids(aurora));
  const [, wednesday] = (await ids(aurora)).sort();
  const ONLY = 'only-borealis';
  await coachOf(borealis).call('publish_phase', { phase: { ...draftFor(borealis), id: ONLY }, ...change('coach-second', 0) });

  const marks = ({ name, phaseName, timeZone, bodyWeight, unit, bench }: Athlete) =>
    [phaseName, timeZone, `Fictional goal of ${name}`, `"value":${bodyWeight}`, `"value":${bench},"unit":"${unit}"`];
  const paths = [
    '/export', '/me', '/today', '/phases', '/phases/phase-1', '/phases/phase-1/workouts/day-1', '/phases/phase-1/workouts/day-4/ghost',
    `/sessions/${wednesday}`, `/sessions/${wednesday}/ghost`, '/calendar?from=2030-03-01&to=2030-03-31', '/metrics?kind=body-weight',
    '/progress', '/progress/records', '/progress/trends', `/progress/exercises/${BENCH}`, `/exercises/${BENCH}/history`, '/mcp-keys',
  ];
  await each(async ({ athlete }, coach) => {
    const other = otherThan(athlete);
    const answers = new Map<string, string>();
    for (const path of paths) answers.set(path, JSON.stringify(await world.read(athlete, path)));
    for (const [name, args] of [
      ['get_coaching_brief', {}],
      ['get_athlete_context', {}],
      ['get_phase', { phaseId: 'phase-1' }],
      ['get_workout', { phaseId: 'phase-1', occurrenceId: 'day-2', comparables: true }],
      ['get_exercise_history', { exercise: BENCH }],
      ['get_workout_exceptions', {}],
      ['get_exercise_analytics', { exercise: BENCH }],
      ['get_progress_summary', {}],
      ['list_records', {}],
      ['get_body_metrics', { kind: 'body-weight' }],
      ['get_trends', { exercise: BENCH }],
    ] as const) {
      answers.set(name, JSON.stringify(await coach.call(name, args)));
    }
    for (const [source, text] of answers) for (const mark of marks(other)) expect(text, source).not.toContain(mark);
    // The marks do find their own athlete.
    for (const mark of marks(athlete)) expect(answers.get('/export')).toContain(mark);
  });

  // Aurora's credentials with an ID that only Borealis has.
  const mine = await world.everything(aurora);
  const theirs = await world.everything(borealis);
  const hidden = { phaseId: ONLY, occurrenceId: 'day-4' };
  const stolen = coachOf(aurora);
  for (const [name, args] of [
    ['get_phase', { phaseId: ONLY }],
    ['get_workout', hidden],
    ['reschedule_workout', { ...hidden, toDate: '2030-03-19', ...change('stolen-move', 1) }],
    ['update_workouts', { phaseId: ONLY, changes: [{ occurrenceId: 'day-4', workout: draftFor(aurora).workouts[0] }], ...change('stolen-edit', 1) }],
  ] as const) {
    expect(await stolen.refused(name, args), name).toMatchObject({ code: 'not_found' });
  }
  for (const path of [`/phases/${ONLY}`, `/phases/${ONLY}/workouts/day-4`, `/phases/${ONLY}/workouts/day-4/ghost`]) {
    expect((await world.http(aurora, path)).status, path).toBe(404);
  }
  expect(await world.everything(aurora)).toBe(mine);
  expect(await world.everything(borealis)).toBe(theirs);

  // Her phone, sent to his workout.
  const { page } = world.phones[0]!;
  await page.goto(`${new URL(MCP_URL).origin}/calendar/workout/${ONLY}/day-4`);
  await expect(page.getByText('This workout did not load')).toBeVisible();
  await expect(page.getByText('Squat and press')).toHaveCount(0);
  await expect(page.getByText(borealis.phaseName)).toHaveCount(0);
});

test('a key does no more than it was made for, and nothing once revoked or expired', async () => {
  const phone = world.phones[0]!;
  const { page, athlete } = phone;
  await page.goto(`${new URL(MCP_URL).origin}/settings`);
  await openSection(page, 'MCP keys');
  const readOnly = await connectCoach(await createKey(page, 'Synthetic reader', [], '30 days'));
  const spare = await createKey(page, 'Synthetic spare', ['Change plans'], '30 days');
  const full = coachOf(athlete);
  const other = coachOf(otherThan(athlete));

  const names = async ({ client }: Coach) => (await client.listTools()).tools.map(({ name }) => name);
  const withheld = ['get_body_metrics', 'publish_phase', 'reschedule_workout', 'update_profile', 'update_workouts'];
  expect((await names(full)).filter((name) => !withheld.includes(name)).sort()).toEqual((await names(readOnly)).sort());

  const before = await world.everything(athlete);
  const { phase } = await readOnly.call<{ phase: Phase }>('get_phase', { phaseId: 'phase-1' });
  const { profile } = await full.call<{ profile: { revision: number; updatedAt?: string } }>('get_athlete_context');
  const { revision, updatedAt: _, ...editable } = profile;
  for (const [name, args] of [
    ['publish_phase', { phase: strip(phase), ...change('reader-publish', phase.revision) }],
    ['update_workouts', { phaseId: 'phase-1', changes: [{ occurrenceId: 'day-4', workout: phase.workouts[0] }], ...change('reader-edit', phase.revision) }],
    ['reschedule_workout', { phaseId: 'phase-1', occurrenceId: 'day-4', toDate: '2030-03-19', ...change('reader-move', phase.revision) }],
    ['update_profile', { profile: editable, ...change('reader-profile', revision) }],
    ['get_body_metrics', { kind: 'body-weight' }],
  ] as const) {
    expect(await readOnly.refused(name, args), name).toMatchObject({ code: 'forbidden' });
  }
  expect(await world.everything(athlete)).toBe(before);
  const goal = `Fictional goal of ${athlete.name}`;
  expect(JSON.stringify(await full.call('get_athlete_context'))).toContain(goal);
  expect(JSON.stringify(await readOnly.call('get_athlete_context'))).not.toContain(goal);

  // Each credential opens its own door only, and an ID needs its own secret.
  const { token } = (await (await world.dev('/__dev/token', { athlete: 'aurora' })).json()) as { token: string };
  expect(await mcpStatus(token)).toBe(401);
  expect((await fetch(`${API_URL}/export`, { headers: { authorization: `Bearer ${full.key}` } })).status).toBe(401);
  expect(await mcpStatus(`${full.key.split('.')[0]}.${other.key.split('.')[1]}`)).toBe(401);
  expect(await mcpStatus()).toBe(401);

  expect(await mcpStatus(spare)).toBe(200);
  const card = region(page, 'MCP keys');
  await card.getByRole('button', { name: 'Revoke Synthetic spare', exact: true }).tap();
  await card.getByRole('button', { name: 'Confirm revoke', exact: true }).tap();
  await expect(card.getByText('Synthetic spare')).toHaveCount(0);
  expect(await mcpStatus(spare)).toBe(401);
  expect(await mcpStatus(readOnly.key)).toBe(200);

  await world.goTo('2030-04-13T16:00:00.000Z');
  expect(await mcpStatus(readOnly.key)).toBe(401);
  expect(await mcpStatus(full.key)).toBe(200);
  expect(await mcpStatus(other.key)).toBe(200);
  await page.reload();
  const expired = card.getByRole('listitem').filter({ hasText: 'Synthetic reader' });
  await expect(expired).toContainText('Expired');
  await card.scrollIntoViewIfNeeded();
  await shot(phone, 'keys-expired');
  await readOnly.client.close();
});

test('the server log names no athlete, key or private detail', () => {
  expect(world.log.split('\n').length).toBeGreaterThan(100);
  for (const { athlete } of world.phones) {
    for (const secret of [coachOf(athlete).key, coachOf(athlete).key.split('.')[1]!, athlete.phaseName, String(athlete.bodyWeight), 'synthetic-sub-', 'Fictional']) {
      expect(world.log).not.toContain(secret);
    }
  }
});
