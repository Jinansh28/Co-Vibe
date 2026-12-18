import React, { useState } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { NotificationProvider } from '../../context/NotificationContext.js';
import { CreateProjectModal } from './CreateProjectModal.js';

function openDialog(create = vi.fn().mockResolvedValue(vi.fn().mockResolvedValue(undefined))) {
  function Harness() {
    const [open, setOpen] = useState(false);
    return (
      <NotificationProvider>
        <button onClick={() => setOpen(true)}>New Project</button>
        {open && <CreateProjectModal onCreateProject={create} onClose={() => setOpen(false)} />}
      </NotificationProvider>
    );
  }
  render(<Harness />);
  const trigger = screen.getByRole('button', { name: 'New Project' });
  trigger.focus();
  fireEvent.click(trigger);
  const dialog = screen.getByRole('dialog', { name: 'Create Project' });
  const name = screen.getByLabelText(/Project Name/);
  const submit = screen.getByTestId('create-project-submit-btn');
  return { create, dialog, name, submit, trigger };
}

describe('Create Project dialog', () => {
  it.each(['', '   '])('validates an empty or whitespace-only name (%j)', (value) => {
    const { name, create, submit } = openDialog();
    expect(document.activeElement).toBe(name);
    fireEvent.change(name, { target: { value } });
    fireEvent.click(submit);
    expect(screen.getByRole('alert').textContent).toMatch(/name is required/i);
    expect(name.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(name);
    expect(create).not.toHaveBeenCalled();
  });
  it('focuses the invalid repository URL and preserves the other fields', () => {
    const { name, submit, create } = openDialog();
    fireEvent.change(name, { target: { value: 'Example' } });
    const url = screen.getByLabelText(/Repository URL/);
    fireEvent.change(url, { target: { value: 'invalid' } });
    fireEvent.click(submit);
    expect(document.activeElement).toBe(url);
    expect(screen.getByRole('alert').textContent).toMatch(/HTTPS/);
    expect((name as HTMLInputElement).value).toBe('Example');
    expect(create).not.toHaveBeenCalled();
  });
  it('submits once, trims the name and permits empty optional fields', async () => {
    let finish!: (open: () => Promise<void>) => void;
    const create = vi.fn(
      () =>
        new Promise<() => Promise<void>>((resolve) => {
          finish = resolve;
        })
    );
    const { name, submit, dialog, trigger } = openDialog(create);
    fireEvent.change(name, { target: { value: '  Example  ' } });
    fireEvent.click(submit);
    const form = dialog.querySelector('form')!;
    fireEvent.submit(form);
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith({
      name: 'Example',
      description: undefined,
      repoUrl: undefined,
    });
    expect((submit as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(name, { key: 'Escape' });
    expect(screen.getByRole('dialog')).toBe(dialog);
    const open = vi.fn().mockResolvedValue(undefined);
    await act(async () => finish(open));
    expect(open).toHaveBeenCalledOnce();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
  it.each(['Cancel', 'Close Create Project', 'Escape'])(
    'dismisses with %s and restores focus without creating a project',
    (action) => {
      const { create, name, submit, trigger } = openDialog();
      const close = screen.getByRole('button', { name: 'Close Create Project' });
      submit.focus();
      fireEvent.keyDown(submit, { key: 'Tab' });
      expect(document.activeElement).toBe(close);
      fireEvent.keyDown(close, { key: 'Tab', shiftKey: true });
      expect(document.activeElement).toBe(submit);
      if (action === 'Escape') fireEvent.keyDown(name, { key: 'Escape' });
      else fireEvent.click(screen.getByRole('button', { name: action }));
      expect(create).not.toHaveBeenCalled();
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(document.activeElement).toBe(trigger);
    }
  );
});
