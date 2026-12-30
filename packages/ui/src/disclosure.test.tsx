import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { Dialog } from './Dialog';
import { Disclosure } from './Disclosure';
import { Tag } from './Tag';

function Example() {
  const [open, setOpen] = useState(false);
  return (
    <Disclosure title="Warm-up" marker="01" meta="Solo" open={open} onToggle={() => setOpen(!open)} summary={<p>summary</p>}>
      <p>detail</p>
    </Disclosure>
  );
}

describe('Disclosure', () => {
  it('swaps the summary for the content and reports its state', () => {
    render(<Example />);
    const toggle = screen.getByRole('button', { name: /Warm-up/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByText('summary')).toBeInTheDocument();
    expect(screen.queryByText('detail')).not.toBeInTheDocument();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('detail')).toBeVisible();
    expect(screen.queryByText('summary')).not.toBeInTheDocument();
  });
});

describe('Dialog', () => {
  it('is named by its title and closes on cancel', () => {
    const onClose = vi.fn();
    render(
      <Dialog title="Move workout" onClose={onClose}>
        <Tag tone="ember">Ember</Tag>
      </Dialog>,
    );
    const dialog = screen.getByRole('dialog', { name: 'Move workout' });
    fireEvent(dialog, new Event('cancel', { cancelable: true }));
    expect(onClose).toHaveBeenCalledOnce();
  });
});
