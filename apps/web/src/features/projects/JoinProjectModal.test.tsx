// @vitest-environment jsdom
import React, { useState } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { JoinProjectModal, InvalidJoinCodeError } from './JoinProjectModal.js';
import { NotificationProvider } from '../../context/NotificationContext.js';

function setup(onJoin: (code: string) => Promise<() => Promise<void>>) {
  function Host() {
    const [open, setOpen] = useState(false);
    return (
      <NotificationProvider>
        <button onClick={() => setOpen(true)}>Join a project</button>
        {open && <JoinProjectModal onClose={() => setOpen(false)} onJoin={onJoin} />}
      </NotificationProvider>
    );
  }
  render(<Host />);
  const trigger = screen.getByRole('button', { name: 'Join a project' });
  trigger.focus();
  fireEvent.click(trigger);
  return {
    trigger,
    input: screen.getByLabelText(/Collaboration Code/) as HTMLInputElement,
    submit: screen.getByTestId('join-project-submit-btn'),
  };
}
describe('Join Project', () => {
  it.each(['', '   '])('requires a nonempty code (%j)', (value) => {
    const join = vi.fn();
    const { input, submit } = setup(join);
    expect(document.activeElement).toBe(input);
    fireEvent.change(input, { target: { value } });
    fireEvent.click(submit);
    expect(screen.getByRole('alert').textContent).toContain('required');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(input);
    expect(join).not.toHaveBeenCalled();
  });
  it('retains invalid input, accepts corrections and trims only surrounding whitespace', async () => {
    const open = vi.fn().mockResolvedValue(undefined);
    const join = vi
      .fn()
      .mockRejectedValueOnce(new InvalidJoinCodeError('Invalid or expired collaboration code.'))
      .mockResolvedValueOnce(open);
    const { input, submit } = setup(join);
    fireEvent.change(input, { target: { value: 'wrong' } });
    fireEvent.click(submit);
    await screen.findByRole('alert');
    expect(input.value).toBe('wrong');
    expect(document.activeElement).toBe(input);
    fireEvent.change(input, { target: { value: '  MiX-a9  ' } });
    fireEvent.click(submit);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(join).toHaveBeenLastCalledWith('MiX-a9');
    expect(open).toHaveBeenCalledTimes(1);
  });
  it('accepts only one submission while waiting and preserves the entered code', async () => {
    let confirm!: (open: () => Promise<void>) => void;
    const join = vi.fn(
      () =>
        new Promise<() => Promise<void>>((resolve) => {
          confirm = resolve;
        })
    );
    const { input, submit } = setup(join);
    fireEvent.change(input, { target: { value: 'example' } });
    fireEvent.click(submit);
    fireEvent.submit(input.form!);
    fireEvent.keyDown(input, { key: 'Escape' });
    expect((submit as HTMLButtonElement).disabled).toBe(true);
    expect(submit.textContent).toContain('Joining');
    expect(input.value).toBe('example');
    expect(join).toHaveBeenCalledTimes(1);
    await act(async () => confirm(async () => {}));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
  it.each(['Cancel', 'Close Join Project', 'Escape', 'Backdrop'])(
    'dismisses with %s and restores keyboard focus',
    (how) => {
      const join = vi.fn();
      const { input, trigger, submit } = setup(join);
      const close = screen.getByRole('button', { name: 'Close Join Project' });
      submit.focus();
      fireEvent.keyDown(submit, { key: 'Tab' });
      expect(document.activeElement).toBe(close);
      fireEvent.keyDown(close, { key: 'Tab', shiftKey: true });
      expect(document.activeElement).toBe(submit);
      if (how === 'Escape') fireEvent.keyDown(input, { key: 'Escape' });
      else if (how === 'Backdrop')
        fireEvent.click(screen.getByRole('dialog'), { clientX: 1000, clientY: 1000 });
      else fireEvent.click(screen.getByRole('button', { name: how }));
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(document.activeElement).toBe(trigger);
      expect(join).not.toHaveBeenCalled();
    }
  );
});
