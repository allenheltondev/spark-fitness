import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { AppShell } from './AppShell';
import { BottomNav } from './BottomNav';
import { Button } from './Button';
import { Card } from './Card';
import { Numeral } from './Numeral';
import { ProgressBar } from './ProgressBar';
import { VisuallyHidden } from './VisuallyHidden';

describe('primitives', () => {
  it('Button is a touch-sized non-submitting button by default', () => {
    const onClick = vi.fn();
    render(<Button onClick={onClick}>Go</Button>);
    const button = screen.getByRole('button', { name: 'Go' });
    expect(button).toHaveClass('spark-btn', 'spark-btn--primary');
    expect(button).toHaveAttribute('type', 'button');
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledOnce();
  });

  it('Card with a title is a named region', () => {
    render(<Card title="Next workout">None</Card>);
    expect(screen.getByRole('region', { name: 'Next workout' })).toBeInTheDocument();
  });

  it('Numeral keeps value and unit together', () => {
    const { container } = render(<Numeral value={135} unit="lb" label="Load" />);
    expect(container.querySelector('p')).toHaveTextContent('Load135lb');
  });

  it('ProgressBar exposes a labelled, clamped value', () => {
    render(<ProgressBar label="Total" value={1200} max={1000} valueText="1,200 of 1,000 lb" />);
    const bar = screen.getByRole('progressbar', { name: 'Total' });
    expect(bar).toHaveAttribute('aria-valuenow', '1000');
    expect(bar).toHaveAttribute('aria-valuetext', '1,200 of 1,000 lb');
  });

  it('BottomNav marks only the active item as the current page', () => {
    render(
      <BottomNav
        activeId="b"
        items={[
          { id: 'a', label: 'A', href: '/a' },
          { id: 'b', label: 'B', href: '/b' },
        ]}
      />,
    );
    expect(screen.getByRole('navigation', { name: 'Main' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'B' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: 'A' })).not.toHaveAttribute('aria-current');
  });

  it('AppShell offers a skip link to a focusable main', () => {
    render(<AppShell>content</AppShell>);
    expect(screen.getByRole('link', { name: 'Skip to content' })).toHaveAttribute('href', '#main');
    expect(screen.getByRole('main')).toHaveAttribute('tabindex', '-1');
  });

  it('VisuallyHidden stays available to assistive technology', () => {
    render(<VisuallyHidden>hint</VisuallyHidden>);
    expect(screen.getByText('hint')).toHaveClass('spark-visually-hidden');
  });
});
