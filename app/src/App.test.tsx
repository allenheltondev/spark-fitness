import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { MemoryRouter, Route } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { App } from './App';
import { TodayScreen } from './screens/TodayScreen';
import { useTrainingMode } from './training';

function TrainingProbe() {
  const [active, setActive] = useState(true);
  useTrainingMode(active);
  return <button onClick={() => setActive((on) => !on)}>toggle</button>;
}

const renderAt = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <App>
        <Route path="/train" element={<TrainingProbe />} />
      </App>
    </MemoryRouter>,
  );

const current = () =>
  screen
    .getAllByRole('link')
    .filter((link) => link.getAttribute('aria-current') === 'page')
    .map((link) => link.textContent);

describe('shell', () => {
  it('marks exactly the active destination across all four', () => {
    renderAt('/');
    expect(current()).toEqual(['Today']);
    for (const name of ['Calendar', 'Progress', 'Settings', 'Today']) {
      fireEvent.click(screen.getByRole('link', { name }));
      expect(screen.getByRole('heading', { level: 1, name })).toBeInTheDocument();
      expect(current()).toEqual([name]);
      expect(document.title).toBe(`${name} · Spark`);
      expect(screen.getByRole('main')).toHaveFocus();
    }
  });

  it('hides navigation only while training mode is active', () => {
    renderAt('/train');
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'toggle' }));
    expect(screen.getByRole('navigation', { name: 'Main' })).toBeInTheDocument();
  });

  it('sends unknown paths to Today', () => {
    renderAt('/nope');
    expect(screen.getByRole('heading', { level: 1, name: 'Today' })).toBeInTheDocument();
  });

  it('shows the local date and an honest empty state', () => {
    render(<TodayScreen now={new Date(2030, 0, 7, 12)} />);
    expect(screen.getByText(/January 7/)).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'No workout yet' })).toBeInTheDocument();
  });
});

describe('playground (development)', () => {
  it('reproduces a clip sequence from its seed', async () => {
    renderAt('/playground');
    const seed = await screen.findByRole('textbox', { name: 'Seed' });
    const sequence = () => screen.getByRole('list', { name: 'Clip sequence' }).textContent;
    const first = sequence();
    const others = ['b', 'c', 'd', 'e'].map((value) => {
      fireEvent.change(seed, { target: { value } });
      return sequence();
    });
    fireEvent.change(seed, { target: { value: 'spark' } });
    expect(sequence()).toBe(first);
    expect(others.some((other) => other !== first)).toBe(true);
  });
});
