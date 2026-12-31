import { ExerciseIdSchema, IdSchema } from '@spark/domain';
import { Screen } from '@spark/ui';
import { useSearchParams } from 'react-router-dom';
import { useApi } from '../api';
import { LiftDetail, type LiftState, type View } from '../progress/LiftDetail';
import { NoHistory, Overview } from '../progress/Overview';
import { Brand } from './Brand';
import './screens.css';

const VIEWS: readonly string[] = ['estimated', 'singles', 'reps', 'load', 'trends'] satisfies View[];

/** `?lift=` opens one exercise; without it, the overview. The query string keeps the place across back and reload. */
export function ProgressScreen() {
  const api = useApi();
  const [params, setParams] = useSearchParams();
  const lift = ExerciseIdSchema.safeParse(params.get('lift')).data;
  const phaseId = IdSchema.safeParse(params.get('phase')).data;
  const view = params.get('view');
  const reps = Number(params.get('reps'));
  const state: LiftState | undefined = lift
    ? {
        lift,
        phaseId,
        view: view && VIEWS.includes(view) ? (view as View) : undefined,
        reps: Number.isInteger(reps) && reps > 0 ? reps : undefined,
        load: params.get('load') ?? undefined,
      }
    : undefined;

  /** Changing a control replaces the entry, so that back still returns to the overview. */
  const show = (next: LiftState) =>
    setParams(
      {
        lift: next.lift,
        ...(next.view && { view: next.view }),
        ...(next.phaseId && { phase: next.phaseId }),
        ...(next.reps && { reps: String(next.reps) }),
        ...(next.load && { load: next.load }),
      },
      { replace: true },
    );

  return (
    <>
      <Brand />
      {!api ? (
        <Screen title="Progress">
          <NoHistory />
        </Screen>
      ) : state ? (
        <LiftDetail key={state.lift} state={state} onChange={show} />
      ) : (
        <Overview phaseId={phaseId} onPhase={(phase) => setParams(phase ? { phase } : {}, { replace: true })} />
      )}
    </>
  );
}
