import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import App from '../src/App';

describe('App', () => {
  it('renders a main element', () => {
    const { getByRole } = render(<App />);
    expect(getByRole('main')).toBeInTheDocument();
  });
});
