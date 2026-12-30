import { createCelebrationLog } from '@spark/animations';
import { currentStep, isPerformed, previousOpenStep, timerRemainingMs, type SessionView, type TrainingEvent } from '@spark/domain';
import { Button, Dialog, Screen, VisuallyHidden } from '@spark/ui';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useAuth } from '../auth';
import { describeError, useComparables, useDataSource, useRecords, useSession, useViewMemory } from '../data';
import { AdjustDrawer } from '../session/AdjustDrawer';
import type { Problem } from '../session/controller';
import { describeResult, formatClock } from '../session/format';
import { PlanSet } from '../session/PlanSet';
import { describeRecord, Recap } from '../session/Recap';
import { RestView } from '../session/RestView';
import '../session/session.css';
import type { LocalTraining } from '../session/store';
import type { Celebration } from '../session/TrainingSpark';
import { useLocalTraining, useNow, useTraining, type Training } from '../session/useTraining';
import { WorkView } from '../session/WorkView';
import { useTrainingMode } from '../training';
import { exerciseName, formatSeconds } from '../workout/format';
import { WorkoutPreview } from '../workout/WorkoutPreview';
import { Brand } from './Brand';
import { ErrorCard, Loading } from './parts';
import './screens.css';

/** Focused training: one set or one rest at a time, then what actually happened. */
export function TrainScreen() {
  const { sessionId = '' } = useParams();
  useTrainingMode();
  if (!useDataSource()) return <Exit />;
  return <Session key={sessionId} sessionId={sessionId} />;
}

const Exit = () => (
  <Link className="back" to="/">
    ‹ Today
  </Link>
);

function Session({ sessionId }: { sessionId: string }) {
  const { data, error, refetch } = useSession(sessionId);
  const { ready, local } = useLocalTraining(sessionId);
  if (data && ready) return <Trainer view={data} local={local} />;
  return (
    <>
      <Exit />
      <Screen title="Training">
        {error !== undefined ? (
          <ErrorCard title="Your workout did not load" error={error} onRetry={refetch} />
        ) : (
          <Loading label="Loading workout…" />
        )}
      </Screen>
    </>
  );
}

function Trainer({ view, local }: { view: SessionView; local: LocalTraining | undefined }) {
  const training = useTraining(view, local);
  const { state, controller, steps, ending } = training;
  const { status, prescription } = view.session;
  const [openedActive] = useState(status === 'active');
  const [editing, setEditing] = useState<string>();
  const navigate = useNavigate();
  const left = status === 'abandoned' && openedActive;
  useEffect(() => {
    if (left) void navigate('/', { replace: true });
  }, [left, navigate]);

  const step = steps.find(({ targetId }) => targetId === editing);
  const drawer = step && (
    <AdjustDrawer
      key={step.targetId}
      title={state.results[step.targetId] ? 'Correct set' : 'Adjust set'}
      target={step.target}
      movement={prescription.blocks[step.blockIndex]!.movements[step.movementIndex]!}
      result={state.results[step.targetId]}
      unit={steps.find(({ target }) => target.load)?.target.load?.unit ?? 'lb'}
      onClose={() => setEditing(undefined)}
      onUndo={state.results[step.targetId] && (() => {
        controller.dispatch({ type: 'undo', targetId: step.targetId });
        setEditing(undefined);
      })}
      onSave={(actual) => {
        const { targetId } = step;
        if (!state.results[targetId]) controller.dispatch({ type: 'log', targetId, actual });
        else if (actual) controller.dispatch({ type: 'correct', targetId, actual });
        setEditing(undefined);
      }}
    />
  );

  if (status === 'abandoned') {
    if (left) return null;
    return (
      <>
        <Exit />
        <Screen title="Workout over">
          <p>{prescription.name} is no longer in progress.</p>
        </Screen>
      </>
    );
  }
  return (
    <div className="train">
      {status === 'completed' ? (
        <>
          <Exit />
          <Notices training={training} />
          <Recap view={view} training={training} onEdit={setEditing} />
        </>
      ) : state.execution.stage === 'finished' || ending ? (
        <Closing training={training} name={prescription.name} />
      ) : (
        <Live view={view} training={training} onEdit={setEditing} />
      )}
      {drawer}
    </div>
  );
}

/** Between the last tap and the API's answer, or for as long as there is no connection. */
function Closing({ training, name }: { training: Training; name: string }) {
  const { state, steps, sync, ending, controller } = training;
  const open = steps.filter(({ targetId }) => !state.results[targetId]);
  return (
    <>
      <Exit />
      <Screen title={name} eyebrow={`${steps.length - open.length} of ${steps.length} sets logged`}>
        <Notices training={training} />
        {ending ? (
          sync !== 'waiting' && <Loading label={ending === 'abandon' ? 'Leaving…' : 'Finishing…'} />
        ) : (
          <>
            <Button block onClick={() => controller.end('complete')}>
              Finish workout
            </Button>
            {open[0] && (
              <Button variant="secondary" block onClick={() => controller.dispatch({ type: 'go-to', targetId: open[0]!.targetId })}>
                Back to the open sets
              </Button>
            )}
          </>
        )}
      </Screen>
    </>
  );
}

/** Never in the way: training goes on under every one of these. */
function Notices({ training: { sync, problem, steps, state, controller } }: { training: Training }) {
  return (
    <>
      {sync === 'waiting' && (
        <div className="notice notice--warn notice--row" role="status">
          <p>Saved on this phone. Waiting for a connection.</p>
          <Button variant="quiet" onClick={() => controller.retry()}>
            Try now
          </Button>
        </div>
      )}
      {problem && (
        <div className="notice notice--warn" role="alert">
          <ProblemText problem={problem} steps={steps} state={state} />
          <div className="row">
            {problem.kind === 'conflict' && (
              <Button variant="secondary" onClick={() => controller.resolve('mine')}>
                Use mine
              </Button>
            )}
            <Button variant="quiet" onClick={() => controller.resolve('theirs')}>
              {problem.kind === 'conflict' ? 'Keep the other' : 'OK'}
            </Button>
          </div>
        </div>
      )}
    </>
  );
}

function ProblemText({ problem, steps, state }: { problem: Problem } & Pick<Training, 'steps' | 'state'>) {
  if (problem.kind === 'moved') return <p>This workout moved on from another device. You are at its latest set.</p>;
  const step = steps.find(({ targetId }) => targetId === problem.targetId);
  const set = step ? `${exerciseName(step.target.exercise)}, ${step.blockType === 'solo' ? 'set' : 'round'} ${step.round}` : 'The workout';
  if (problem.kind === 'refused') {
    return (
      <p>
        {set} was not saved. {describeError(problem.error)}
      </p>
    );
  }
  const theirs = state.results[problem.targetId];
  return (
    <p>
      {set} was changed on another device, so yours was not saved. There: {theirs ? describeResult(theirs) : 'not logged'}. Yours:{' '}
      {problem.mine ? describeResult(problem.mine) : 'not logged'}.
    </p>
  );
}

/** Keeps each set's, each rest's and the plan's scroll offsets apart. */
function useScrollMemory(key: string) {
  const memory = useViewMemory();
  useLayoutEffect(() => {
    window.scrollTo(0, (memory.get(key) as number | undefined) ?? 0);
    const save = () => memory.set(key, window.scrollY);
    window.addEventListener('scroll', save, { passive: true });
    return () => window.removeEventListener('scroll', save);
  }, [memory, key]);
}

/** Longer than the sneeze, so that it always ends before Spark goes back to work. */
const CELEBRATION_MS = 3_000;

/** Each record once per athlete, whatever is reloaded. */
function useCelebration(sessionId: string, { state, steps }: Training) {
  const { subject } = useAuth();
  const records = useRecords(sessionId).data?.records;
  const [celebration, setCelebration] = useState<Celebration>();
  const [log] = useState(() => createCelebrationLog(subject ?? '', window.localStorage));
  useEffect(() => {
    const fresh = (records ?? []).filter((record) => {
      const { targetId } = record.metric.sourceIds[0]!;
      return log.claim(`${record.id}@${sessionId}/${targetId}`);
    });
    const holder = steps.find(({ targetId }) => targetId === fresh[0]?.metric.sourceIds[0]?.targetId);
    if (holder) queueMicrotask(() => setCelebration({ key: `${fresh[0]!.id}@${holder.targetId}`, energy: holder.target.energy }));
  }, [records, log, sessionId, steps]);
  useEffect(() => {
    if (!celebration) return;
    const timer = setTimeout(() => setCelebration(undefined), CELEBRATION_MS);
    return () => clearTimeout(timer);
  }, [celebration]);
  const latest = records?.find(({ metric }) => metric.sourceIds[0]?.targetId === state.lastTargetId);
  return { celebration, record: latest && describeRecord(latest) };
}

function Live({ view, training, onEdit }: { view: SessionView; training: Training; onEdit: (targetId: string) => void }) {
  const { session } = view;
  const workout = session.prescription;
  const { state, steps, controller } = training;
  const execution = state.execution as Exclude<typeof state.execution, { stage: 'finished' }>;
  const step = currentStep(state, steps)!;
  const block = workout.blocks[step.blockIndex]!;
  const paused = execution.pausedAt !== undefined;
  const now = useNow(execution.timer?.state === 'running', training.at);
  const restLeft = execution.stage === 'resting' ? timerRemainingMs(execution.timer, now) : 0;
  const dispatch = (event: TrainingEvent) => controller.dispatch(event);
  const { celebration, record } = useCelebration(session.id, training);

  const restOver = execution.stage === 'resting' && restLeft === 0 && !paused;
  useEffect(() => {
    if (restOver) controller.dispatch({ type: 'rest-over' });
  }, [restOver, controller]);

  const comparable = useComparables(session.id).data?.sets.find(({ targetId }) => targetId === step.targetId)?.comparable;
  const lastTime =
    comparable?.status === 'available' && comparable.value
      ? { display: comparable.value.performance.display, localDate: comparable.value.localDate }
      : undefined;

  const [params, setParams] = useSearchParams();
  const planOpen = params.has('plan');
  const navigate = useNavigate();
  const openedHere = (useLocation().state as { plan?: boolean } | null)?.plan === true;
  const openPlan = () => setParams({ plan: '1' }, { state: { plan: true } });
  // Going back keeps the device's back button and this one equivalent.
  const closePlan = () => (openedHere ? void navigate(-1) : setParams({}, { replace: true }));
  const [menu, setMenu] = useState(false);

  const stage = `${step.targetId}:${restLeft > 0 ? 'rest' : 'work'}`;
  useScrollMemory(`scroll:${session.id}:${planOpen ? 'plan' : stage}`);
  const planButton = useRef<HTMLButtonElement>(null);
  const backButton = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const wasOpen = useRef(planOpen);
  useEffect(() => {
    if (wasOpen.current === planOpen) return;
    wasOpen.current = planOpen;
    (planOpen ? backButton : planButton).current?.focus({ preventScroll: true });
  }, [planOpen]);
  // The button just used may be gone. Give keyboards and screen readers a place in the new view.
  const shown = useRef(`${stage}:${paused}`);
  useEffect(() => {
    const next = `${stage}:${paused}`;
    if (shown.current === next) return;
    shown.current = next;
    if (document.activeElement === document.body) heading.current?.focus({ preventScroll: true });
  }, [stage, paused]);

  const props = { training, step, block, now, heading, celebration, dispatch };
  const result = state.lastTargetId ? state.results[state.lastTargetId] : undefined;
  return (
    <>
      <div className="train__main" hidden={planOpen}>
        <div className="topbar train__bar">
          <Brand />
          <div className="train__buttons">
            {!paused && (
              <Button variant="quiet" onClick={() => dispatch({ type: 'pause' })}>
                Pause
              </Button>
            )}
            <Button variant="quiet" aria-haspopup="dialog" onClick={() => setMenu(true)}>
              Menu
            </Button>
            <Button ref={planButton} variant="quiet" onClick={openPlan}>
              Plan
            </Button>
          </div>
        </div>
        <VisuallyHidden>
          <span role="status">
            {result && `${describeResult(result)}${result.status === 'skipped' ? '' : ' logged'}. `}
            {execution.stage === 'resting' && restLeft > 0 && `Rest ${formatSeconds(execution.timer.durationSeconds)}.`}
          </span>
        </VisuallyHidden>
        <Notices training={training} />
        {paused ? (
          <Paused ref={heading} training={training} now={now} onResume={() => dispatch({ type: 'resume' })} />
        ) : execution.stage === 'resting' && restLeft > 0 ? (
          <RestView {...props} timer={execution.timer} record={record} />
        ) : (
          <WorkView {...props} lastTime={lastTime} onAdjust={() => onEdit(step.targetId)} />
        )}
      </div>
      {planOpen && (
        <div>
          <div className="topbar">
            <Brand />
            <Button ref={backButton} variant="secondary" onClick={closePlan}>
              Back to workout
            </Button>
          </div>
          <Screen title="Plan" eyebrow={workout.name}>
            {execution.stage === 'resting' && restLeft > 0 && (
              <p className="muted">
                Rest left <span role="timer">{formatClock(restLeft)}</span>
              </p>
            )}
            <WorkoutPreview
              workout={workout}
              substitutions={session.planChanges ?? []}
              stateKey={`session:${session.id}`}
              currentBlockId={block.id}
              renderSet={(target, label) => (
                <PlanSet
                  target={target}
                  label={label}
                  state={state}
                  current={target.id === step.targetId}
                  action="Go to this set"
                  onEdit={() => onEdit(target.id)}
                  onOpen={
                    paused
                      ? undefined
                      : () => {
                          dispatch({ type: 'go-to', targetId: target.id });
                          closePlan();
                        }
                  }
                />
              )}
            />
          </Screen>
        </div>
      )}
      {menu && <Menu training={training} paused={paused} onClose={() => setMenu(false)} />}
    </>
  );
}

function Paused({ ref, training: { state, steps }, now, onResume }: {
  ref: React.Ref<HTMLHeadingElement>;
  training: Training;
  now: number;
  onResume: () => void;
}) {
  const step = currentStep(state, steps)!;
  const timer = state.execution.stage === 'finished' ? undefined : state.execution.timer;
  const left = timer && formatClock(timerRemainingMs(timer, now));
  return (
    <div className="paused">
      <h1 ref={ref} tabIndex={-1}>
        Paused
      </h1>
      {left && (
        <p className="figures figures--full">
          <span className="figures__row" data-testid="figures">
            {left}
          </span>
          <span className="figures__note">{timer.kind === 'rest' ? 'Rest left' : 'Interval left'}</span>
        </p>
      )}
      <p className="muted">
        {timer?.kind === 'rest' ? 'Next' : 'On'}: {exerciseName(step.target.exercise)}, {step.blockType === 'solo' ? 'set' : 'round'}{' '}
        {step.round} of {step.rounds}
      </p>
      <Button block onClick={onResume}>
        Resume
      </Button>
    </div>
  );
}

function Menu({ training: { state, steps, controller }, paused, onClose }: { training: Training; paused: boolean; onClose: () => void }) {
  const [confirming, setConfirming] = useState<'finish' | 'leave'>();
  const results = Object.values(state.results);
  const open = steps.length - results.length;
  const act = (event: TrainingEvent) => {
    controller.dispatch(event);
    onClose();
  };
  if (confirming) {
    const finishing = confirming === 'finish';
    return (
      <Dialog key={confirming} title={finishing ? 'Finish workout?' : 'Leave this workout?'} onClose={onClose}>
        <p>
          {results.filter(isPerformed).length} of {steps.length} sets are done.{' '}
          {finishing ? open > 0 && 'Sets you did not log stay unknown.' : 'It stays unfinished. Logged sets are kept.'}
        </p>
        <div className="row">
          <Button variant={finishing ? 'primary' : 'secondary'} onClick={() => (finishing ? act({ type: 'finish' }) : (controller.end('abandon'), onClose()))}>
            {finishing ? 'Yes, finish' : 'Yes, leave it'}
          </Button>
          <Button variant="quiet" onClick={onClose}>
            Keep going
          </Button>
        </div>
      </Dialog>
    );
  }
  return (
    <Dialog key="menu" title="Workout menu" onClose={onClose}>
      <div className="menu">
        {!paused && open > 1 && (
          <Button variant="quiet" onClick={() => act({ type: 'next' })}>
            Do this set later
          </Button>
        )}
        {!paused && previousOpenStep(state, steps) && (
          <Button variant="quiet" onClick={() => act({ type: 'previous' })}>
            Back to the set you left open
          </Button>
        )}
        <Button variant="secondary" onClick={() => setConfirming('finish')}>
          Finish workout
        </Button>
        <Button variant="quiet" onClick={() => setConfirming('leave')}>
          Leave it
        </Button>
        <Link className="spark-btn spark-btn--quiet" to="/">
          Back to Today
        </Link>
        <p className="muted">Going to Today keeps the workout and its timer running.</p>
        <Button variant="quiet" onClick={onClose}>
          Close
        </Button>
      </div>
    </Dialog>
  );
}
