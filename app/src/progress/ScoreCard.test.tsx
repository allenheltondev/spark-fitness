import { strengthScore } from '@spark/analytics';
import type { StrengthSex } from '@spark/domain';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { ScoreCard } from './ScoreCard';

const show = (strengthSex: StrengthSex | null | undefined) =>
  render(
    <MemoryRouter>
      <ScoreCard strength={strengthScore({ sessions: [], asOf: '2030-03-13T15:00:00.000Z', unit: 'lb', strengthSex }, { timeZone: 'UTC' })} />
    </MemoryRouter>,
  );

describe('ScoreCard', () => {
  it('says what is missing and how to be rid of the card', () => {
    show(null);
    expect(screen.getByRole('link', { name: 'Open Settings' })).toHaveAttribute('href', '/settings/about');
    expect(screen.getByText(/to hide this card/)).toBeInTheDocument();
  });

  it.each(['undisclosed', undefined] as const)('shows nothing for %s', (sex) => {
    expect(show(sex).container).toBeEmptyDOMElement();
  });
});
