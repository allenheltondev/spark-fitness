import type { Metric } from '@spark/analytics';
import { getTrends, PERMISSIONS } from '@spark/api';
import { ExerciseIdSchema, IdSchema, LocalDateSchema } from '@spark/domain';
import { z } from 'zod';
import { defineTool, lines, READ } from './tool';

const say = (metric: Metric<unknown>) =>
  metric.status === 'available' ? metric.display.text : `insufficient evidence. ${metric.missing.message.replace(/\.$/, '')}`;

export const trendsTool = defineTool({
  name: 'get_trends',
  title: 'Trends',
  description:
    'Whether training is moving, over the 12 weeks up to today or within `phaseId` or dates. Without `exercise`: the estimated-strength trend of each main lift, and how the athlete felt after training, with denominators. With `exercise` it adds a backtest against simple baselines, a forecast if the backtest earned one, training density, and pace decay (how much longer later rounds took). A direction of `none` means no clear change: do not describe one. When evidence is insufficient or a forecast is withheld, say so and do not work out your own. No figure is a probability, so never state odds. Mood shows what was reported, not what training caused, and is private without the sensitive permission.',
  permission: PERMISSIONS.read,
  annotations: READ,
  schema: z.object({
    exercise: ExerciseIdSchema.optional().describe('Exact variant ID, such as bench.flat.barbell. get_athlete_context lists them'),
    phaseId: IdSchema.optional().describe('Limits the evidence to one phase. Use instead of from and to'),
    from: LocalDateSchema.optional().describe('First local date to include'),
    to: LocalDateSchema.optional().describe('Last local date to include'),
  }),
  async run(query, { store, service, sensitive }) {
    const report = await getTrends(store, query, service.now, { sensitive });
    const { period, lifts, exercise, mood } = report;
    return {
      data: report,
      text: lines(
        `Trends from ${period.from} through ${period.to}.`,
        ...lifts.map(({ exercise: { name }, trend }) => `- ${name}: ${say(trend)}.`),
        exercise &&
          lines(
            `${query.exercise}:`,
            `- Estimated strength: ${say(exercise.strength.trend)}.`,
            `- Backtest: ${say(exercise.strength.backtest)}.`,
            `- Forecast: ${say(exercise.strength.forecast)}${exercise.strength.forecast.value ? ` on ${exercise.strength.forecast.value.date}` : ''}.`,
            `- Density: ${say(exercise.density.trend)}.`,
            `- Pace of later rounds: ${say(exercise.pace.trend)}.`,
          ),
        `Mood after training: ${say(mood)}.`,
      ),
    };
  },
});
