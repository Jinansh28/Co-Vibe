// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { LoadBoundary, LoadingView } from './LoadBoundary.js';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('turns the loading circle with an animation that exists (BUG-075)', () => {
  render(<LoadingView text="Loading" />);
  const name = (screen.getByRole('status').firstElementChild as HTMLElement).style.animation.match(
    /[a-z]+-[a-z]+/
  )![0];
  const css = fs.readFileSync(
    path.join(import.meta.dirname, '../../features/auth/auth.css'),
    'utf8'
  );
  expect(css).toContain(`@keyframes ${name} {`);
});

it('offers to load the page again when a part of it cannot be loaded', () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const Broken = () => {
    throw new TypeError('Failed to fetch dynamically imported module');
  };
  render(
    <LoadBoundary>
      <Broken />
    </LoadBoundary>
  );
  expect(screen.getByRole('alert').textContent).toContain('could not be opened');
  expect(screen.getByRole('button', { name: 'Load again' })).toBeTruthy();
});
