import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { StatusBar } from '../../src/ui/StatusBar';

describe('StatusBar', () => {
  it('shows hub connected with hub printing', () => {
    render(<StatusBar hub="online" waiting={0} printPath="hub" />);
    const bar = screen.getByRole('status');
    expect(bar).toHaveAttribute('aria-live', 'polite');
    expect(bar).toHaveTextContent('Hub connected');
    expect(bar).toHaveTextContent('Printing via hub');
  });
  it('shows standalone with waiting count and helper printing', () => {
    render(<StatusBar hub="standalone" waiting={3} printPath="helper" />);
    expect(screen.getByRole('status')).toHaveTextContent(
      'Standalone — selling offline, 3 waiting to sync',
    );
    expect(screen.getByRole('status')).toHaveTextContent('Printing via print helper');
  });
  it('shows no printer text', () => {
    render(<StatusBar hub="standalone" waiting={0} printPath="none" />);
    expect(screen.getByRole('status')).toHaveTextContent('No printer — receipts queued');
  });
  it('online with waiting events', () => {
    render(<StatusBar hub="online" waiting={2} printPath="hub" />);
    expect(screen.getByRole('status')).toHaveTextContent('Hub connected — 2 waiting to sync');
  });
  it('warns when the device clock is off by more than 5 minutes', () => {
    render(<StatusBar hub="online" waiting={0} printPath="hub" clockSkewMs={-7 * 60_000} />);
    expect(screen.getByText('Device clock is off by 7 min — check the time')).toBeInTheDocument();
  });
  it('no clock warning within 5 minutes', () => {
    render(<StatusBar hub="online" waiting={0} printPath="hub" clockSkewMs={4 * 60_000} />);
    expect(screen.queryByText(/Device clock/)).toBeNull();
  });
});
