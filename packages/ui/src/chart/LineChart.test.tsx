import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { LineChart, type ChartPoint, type LineChartProps } from './LineChart';
import { valueScale } from './scale';
import { Sparkline } from './Sparkline';

const points: ChartPoint[] = [
  { key: 'a', date: '2030-02-20', value: 170, text: '170 lb' },
  { key: 'b', date: '2030-02-27', value: 175, text: '175 lb' },
  { key: 'c', date: '2030-03-06', value: 180, text: '180 lb' },
];

const chart = (props: Partial<LineChartProps> = {}) =>
  render(
    <LineChart
      title="Estimated strength"
      kind="estimated"
      axisLabel="Estimated max (lb)"
      points={points}
      empty={<p>Log a hard set of 2 to 8 reps.</p>}
      {...props}
    />,
  );
const lines = (container: HTMLElement) => container.querySelectorAll('.spark-chart__plot path.spark-chart__line');

describe('LineChart', () => {
  it('says what to log when there is nothing, and draws no plot', () => {
    const { container } = chart({ points: [] });
    expect(screen.getByRole('group', { name: 'Estimated strength: no data' })).toHaveTextContent('Log a hard set');
    expect(container.querySelector('svg')).toBeNull();
  });

  it('shows one value as a single labelled mark without a line', () => {
    const { container } = chart({ points: [points[0]!] });
    expect(screen.getAllByRole('button', { name: /lb, estimated/ })).toHaveLength(1);
    expect(lines(container)).toHaveLength(0);
    expect(container.querySelector('.spark-chart__label')).toHaveTextContent('170 lb');
    expect(screen.getByText(/one value, 170 lb on/)).toBeInTheDocument();
  });

  it('breaks the line at a gap instead of drawing zero', () => {
    const { container } = chart({ gaps: [{ date: '2030-02-23', note: 'skipped' }] });
    const drawn = lines(container);
    expect(drawn).toHaveLength(1);
    expect(drawn[0]!.getAttribute('d')!.match(/[ML]/g)).toEqual(['M', 'L']);
    expect(screen.getByRole('row', { name: /Feb 23.*No value: skipped/ })).toBeInTheDocument();
    expect(container).not.toHaveTextContent('0 lb ');
  });

  it('tells measured from estimated without colour', () => {
    const estimated = chart().container;
    expect(estimated.querySelectorAll('[data-shape="diamond"]').length).toBeGreaterThan(0);
    expect(estimated.querySelector('figure')).toHaveClass('spark-chart--estimated');
    expect(estimated).toHaveTextContent('Estimated (calculated)');
    const measured = chart({ kind: 'measured', title: 'Singles' }).container;
    expect(measured.querySelectorAll('[data-shape="circle"]').length).toBeGreaterThan(0);
    expect(measured.querySelector('[data-shape="diamond"]')).toBeNull();
    expect(measured).toHaveTextContent('Lifted (measured)');
  });

  it('moves between points with arrow keys, reads them out and opens with Enter', () => {
    const onSelect = vi.fn();
    const { container } = chart({ onSelect });
    const marks = screen.getAllByRole('button', { name: /Show sets/ });
    expect(marks.map((mark) => mark.getAttribute('tabindex'))).toEqual(['-1', '-1', '0']);
    marks[2]!.focus();
    fireEvent.keyDown(marks[2]!, { key: 'ArrowLeft' });
    expect(marks[1]).toHaveFocus();
    expect(container.querySelector('.spark-chart__readout')).toHaveTextContent('175 lb');
    fireEvent.keyDown(marks[1]!, { key: 'Home' });
    expect(marks[0]).toHaveFocus();
    fireEvent.keyDown(marks[0]!, { key: 'ArrowLeft' });
    expect(marks[0]).toHaveFocus();
    fireEvent.keyDown(marks[0]!, { key: 'Enter' });
    expect(onSelect).toHaveBeenLastCalledWith('a');
    fireEvent.click(marks[1]!);
    expect(onSelect).toHaveBeenLastCalledWith('b');
  });

  it('keeps the latest label of a falling line clear of the dates', () => {
    const { container } = chart({ points: [{ ...points[2]!, date: '2030-02-20' }, { ...points[0]!, date: '2030-03-06' }] });
    const label = Number(container.querySelector('.spark-chart__label')!.getAttribute('y'));
    const dates = Math.max(...[...container.querySelectorAll('.spark-chart__tick')].map((tick) => Number(tick.getAttribute('y'))));
    expect(dates - label).toBeGreaterThanOrEqual(13);
  });

  it('keeps a long label of a lone point inside the plot', () => {
    const { container } = chart({ points: [{ ...points[2]!, text: '1286.2 lb·reps/min' }], gaps: [{ date: '2030-02-20', note: 'different work' }] });
    // 18 characters of 7.8 px each, centred, in a plot of 340 px.
    expect(Number(container.querySelector('.spark-chart__label')!.getAttribute('x'))).toBeLessThanOrEqual(340 - 70);
  });

  it('sets noted points apart in shape, words and table, and can name another kind of figure', () => {
    const { container } = chart({
      kind: 'measured',
      kindLabel: 'From logged sets',
      noteLabel: 'Flagged, not in the trend',
      points: [points[0]!, { ...points[1]!, note: 'flagged' }],
    });
    expect(screen.getByRole('button', { name: /175 lb, from logged sets, flagged$/ })).toHaveClass('spark-chart__point--noted');
    expect(screen.getByRole('button', { name: /170 lb, from logged sets$/ })).not.toHaveClass('spark-chart__point--noted');
    expect(screen.getByText('Flagged, not in the trend')).toBeInTheDocument();
    expect(screen.getByRole('row', { name: /Feb 27.*175 lb, flagged/ })).toBeInTheDocument();
    expect(container).not.toHaveTextContent('Lifted');
  });

  it('gives every value with date and unit in a table, which can be shown', () => {
    const onSelect = vi.fn();
    chart({ onSelect });
    const table = screen.getByRole('table', { name: 'Estimated strength, estimated (calculated)' });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringMatching(/Feb 20, 2030.*170 lb/),
      expect.stringMatching(/Feb 27, 2030.*175 lb/),
      expect.stringMatching(/Mar 6, 2030.*180 lb/),
    ]);
    expect(within(table).queryByRole('button')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show as table' }));
    fireEvent.click(within(table).getByRole('button', { name: /175 lb, sets from/ }));
    expect(onSelect).toHaveBeenCalledWith('b');
  });

  it('has hit areas of at least 48 px', () => {
    const { container } = chart();
    for (const hit of container.querySelectorAll('.spark-chart__hit')) {
      expect(Number(hit.getAttribute('width'))).toBeGreaterThanOrEqual(48);
      expect(Number(hit.getAttribute('height'))).toBeGreaterThanOrEqual(48);
    }
  });
});

describe('valueScale', () => {
  it('brackets the data with round ticks, whole ones for reps', () => {
    expect(valueScale([170, 183.3]).ticks).toEqual([170, 175, 180, 185]);
    expect(valueScale([5], true).ticks.every(Number.isInteger)).toBe(true);
    const flat = valueScale([135]);
    expect(flat.min).toBeLessThan(135);
    expect(flat.max).toBeGreaterThan(135);
  });
});

describe('Sparkline', () => {
  it('draws nothing for fewer than two points', () => {
    expect(render(<Sparkline kind="estimated" points={[points[0]!]} />).container).toBeEmptyDOMElement();
    expect(render(<Sparkline kind="estimated" points={points} />).container.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
  });
});
