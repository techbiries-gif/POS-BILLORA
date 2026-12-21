import { useRef, useState } from 'react';
import { describe, it, expect, vi, beforeAll } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Button } from '../../src/ui/Button';
import { Keypad } from '../../src/ui/Keypad';
import { Dialog } from '../../src/ui/Dialog';
import { Money } from '../../src/ui/Money';
import { PinPad } from '../../src/ui/PinPad';
import { centavos } from '../../src/core';
import { injectStyles, px } from './helpers';

beforeAll(() => injectStyles());

describe('Button', () => {
  it('md has min height >= 48px', () => {
    render(<Button>Pay</Button>);
    const h = px(getComputedStyle(screen.getByRole('button', { name: 'Pay' })).minHeight);
    expect(h).toBeGreaterThanOrEqual(48);
  });
  it.each(['primary', 'quiet', 'danger'] as const)('%s md is >= 48px', (variant) => {
    render(<Button variant={variant}>x</Button>);
    const h = px(getComputedStyle(screen.getByRole('button')).minHeight);
    expect(h).toBeGreaterThanOrEqual(48);
  });
  it('xl has min height >= 64px', () => {
    render(<Button size="xl">Charge</Button>);
    const h = px(getComputedStyle(screen.getByRole('button', { name: 'Charge' })).minHeight);
    expect(h).toBeGreaterThanOrEqual(64);
  });
  it('defaults to type=button and fires onClick', async () => {
    const onClick = vi.fn();
    render(<Button onClick={onClick}>Go</Button>);
    const b = screen.getByRole('button', { name: 'Go' });
    expect(b).toHaveAttribute('type', 'button');
    await userEvent.click(b);
    expect(onClick).toHaveBeenCalledOnce();
  });
});

describe('Keypad', () => {
  it('emits "7" on click', async () => {
    const onKey = vi.fn();
    render(<Keypad onKey={onKey} />);
    await userEvent.click(screen.getByRole('button', { name: '7' }));
    expect(onKey).toHaveBeenCalledWith('7');
  });
  it('emits "7" on physical key when focused', async () => {
    const onKey = vi.fn();
    render(<Keypad onKey={onKey} />);
    screen.getByRole('group').focus();
    await userEvent.keyboard('7');
    expect(onKey).toHaveBeenCalledWith('7');
  });
  it('maps Backspace and Enter on the focused pad', () => {
    const onKey = vi.fn();
    render(<Keypad onKey={onKey} />);
    const pad = screen.getByRole('group');
    fireEvent.keyDown(pad, { key: 'Backspace' });
    fireEvent.keyDown(pad, { key: 'Enter' });
    expect(onKey).toHaveBeenNthCalledWith(1, '⌫');
    expect(onKey).toHaveBeenNthCalledWith(2, 'Enter');
  });
  it('does not double-fire Enter when a key button has focus', async () => {
    const onKey = vi.fn();
    render(<Keypad onKey={onKey} />);
    screen.getByRole('button', { name: 'Enter' }).focus();
    await userEvent.keyboard('{Enter}');
    expect(onKey).toHaveBeenCalledTimes(1);
  });
  it('renders all standard keys and honours custom layout', () => {
    const { unmount } = render(<Keypad onKey={() => {}} />);
    for (const k of ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '00', '.', 'Enter']) {
      expect(screen.getByRole('button', { name: k })).toBeInTheDocument();
    }
    expect(screen.getByRole('button', { name: 'Backspace' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Clear' })).toBeInTheDocument();
    unmount();
    render(<Keypad onKey={() => {}} keys={[['1', '2']]} />);
    expect(screen.getAllByRole('button')).toHaveLength(2);
  });
  it('keys are >= 64px tall', () => {
    render(<Keypad onKey={() => {}} />);
    const h = px(getComputedStyle(screen.getByRole('button', { name: '5' })).minHeight);
    expect(h).toBeGreaterThanOrEqual(64);
  });
});

function DialogHarness({ withRef = false }: { withRef?: boolean }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  return (
    <>
      <button onClick={() => setOpen(true)}>Open</button>
      {open && (
        <Dialog
          title="Confirm"
          onClose={() => setOpen(false)}
          initialFocusRef={withRef ? ref : undefined}
        >
          <button>First</button>
          <input ref={ref} aria-label="Note" />
          <button>Last</button>
        </Dialog>
      )}
    </>
  );
}

describe('Dialog', () => {
  it('has dialog semantics labelled by its title', async () => {
    render(<DialogHarness />);
    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    const d = screen.getByRole('dialog', { name: 'Confirm' });
    expect(d).toHaveAttribute('aria-modal', 'true');
  });
  it('traps Tab and Shift+Tab inside', async () => {
    render(<DialogHarness />);
    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    const dialog = screen.getByRole('dialog');
    for (let i = 0; i < 8; i++) {
      await userEvent.tab();
      expect(dialog.contains(document.activeElement)).toBe(true);
    }
    for (let i = 0; i < 8; i++) {
      await userEvent.tab({ shift: true });
      expect(dialog.contains(document.activeElement)).toBe(true);
    }
  });
  it('focuses initialFocusRef', async () => {
    render(<DialogHarness withRef />);
    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    expect(screen.getByRole('textbox', { name: 'Note' })).toHaveFocus();
  });
  it('Esc closes and focus returns to the opener', async () => {
    render(<DialogHarness />);
    const opener = screen.getByRole('button', { name: 'Open' });
    await userEvent.click(opener);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(opener).toHaveFocus();
  });
  it('Esc calls onClose', async () => {
    const onClose = vi.fn();
    render(
      <Dialog title="T" onClose={onClose}>
        <button>ok</button>
      </Dialog>,
    );
    await userEvent.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledOnce();
  });
});

describe('Money', () => {
  it('renders ₱1,234.50 for 123450', () => {
    render(<Money value={centavos(123450)} />);
    expect(screen.getByText('₱1,234.50')).toBeInTheDocument();
  });
  it('uses mono tabular styling class', () => {
    render(<Money value={centavos(5)} />);
    expect(screen.getByText('₱0.05')).toHaveClass('dl-money');
  });
});

describe('PinPad', () => {
  it('masks digits and submits when length reached', async () => {
    const onSubmit = vi.fn();
    render(<PinPad length={4} onSubmit={onSubmit} />);
    for (const d of ['2', '5', '8']) await userEvent.click(screen.getByRole('button', { name: d }));
    expect(screen.queryByText('258')).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent('3 of 4 digits');
    expect(onSubmit).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: '0' }));
    expect(onSubmit).toHaveBeenCalledWith('2580');
  });
  it('backspace and clear edit the entry', async () => {
    const onSubmit = vi.fn();
    render(<PinPad length={4} onSubmit={onSubmit} />);
    await userEvent.click(screen.getByRole('button', { name: '1' }));
    await userEvent.click(screen.getByRole('button', { name: '2' }));
    await userEvent.click(screen.getByRole('button', { name: 'Backspace' }));
    expect(screen.getByRole('status')).toHaveTextContent('1 of 4 digits');
    await userEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(screen.getByRole('status')).toHaveTextContent('0 of 4 digits');
  });
  it('accepts physical digits', async () => {
    const onSubmit = vi.fn();
    render(<PinPad length={4} onSubmit={onSubmit} />);
    screen.getByRole('group').focus();
    await userEvent.keyboard('1470');
    expect(onSubmit).toHaveBeenCalledWith('1470');
  });
});
