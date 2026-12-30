import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { Placeholder } from './Placeholder';

it('renders its title as a heading', () => {
  render(<Placeholder title="Hello" />);
  expect(screen.getByRole('heading', { name: 'Hello' })).toBeInTheDocument();
});
