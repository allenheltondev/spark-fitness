import { ghostRace, ghostRun, type BlockGhost } from '@spark/analytics';
import { Card } from '@spark/ui';
import type { Training } from '../session/useTraining';
import { blockTitle } from '../workout/WorkoutPreview';
import './ghost.css';

/** How each raced block went. Mood plays no part. */
export function GhostRecap({ training, ghosts }: { training: Training; ghosts: readonly BlockGhost[] }) {
  const { view, state, steps } = training;
  const { session } = view;
  const results = Object.values(state.results);
  const now = new Date(training.at).toISOString();

  const rows = session.prescription.blocks.flatMap((block) => {
    const ghost = ghosts.find(({ blockId }) => blockId === block.id)?.ghost;
    const begun = steps.some((step) => step.blockId === block.id && state.results[step.targetId]);
    const run = ghostRun({ session, results, blockId: block.id, now });
    if (!ghost || !begun || (run.status === 'insufficient' && run.missing.code === 'not_raced')) return [];
    const race = ghostRace({ session, results, blockId: block.id, now, ghost });
    const text =
      run.status === 'insufficient'
        ? run.missing.message
        : race.status === 'available'
          ? `${run.display.text} · ${race.display.text}`
          : ghost.status === 'insufficient' && ghost.missing.code !== 'review_required'
            ? `${run.display.text} · new benchmark`
            : run.display.text;
    return [{ id: block.id, title: blockTitle(block), text }];
  });
  if (rows.length === 0) return null;
  return (
    <Card title="Ghost races">
      <ul className="ghost-recap">
        {rows.map(({ id, title, text }) => (
          <li key={id}>
            <strong>{title}</strong>
            <span>{text}</span>
          </li>
        ))}
      </ul>
    </Card>
  );
}
