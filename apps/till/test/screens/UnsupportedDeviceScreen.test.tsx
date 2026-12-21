import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { UnsupportedDeviceScreen } from '../../src/screens/UnsupportedDeviceScreen';

describe('UnsupportedDeviceScreen', () => {
  it('says the device cannot be a till and what to use instead', () => {
    render(<UnsupportedDeviceScreen />);
    expect(
      screen.getByRole('heading', { name: "This device can't be used as a till." }),
    ).toBeTruthy();
    expect(
      screen.getByText(
        'Use a PC (Chrome or Edge on Windows or Linux) or an Android tablet (Chrome).',
      ),
    ).toBeTruthy();
  });

  it('says a Mac or Chromebook can still be used for the back office', () => {
    render(<UnsupportedDeviceScreen />);
    expect(
      screen.getByText(
        'You can still use this device for the back office: sign in to the back office in the browser.',
      ),
    ).toBeTruthy();
  });
});
