// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { JoinProjectModal } from './JoinProjectModal.js';
import { NotificationProvider } from '../../context/NotificationContext.js';

function renderModal(ui: React.ReactElement) {
  return render(<NotificationProvider>{ui}</NotificationProvider>);
}

describe('JoinProjectModal Component', () => {
  const onClose = vi.fn();
  const onJoin = vi.fn();

  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('does not render when isOpen is false', () => {
    renderModal(<JoinProjectModal isOpen={false} onClose={onClose} onJoin={onJoin} />);
    expect(screen.queryByTestId('join-project-modal')).toBeNull();
  });

  it('validates empty collaboration code and submits trimmed code on success', async () => {
    onJoin.mockResolvedValueOnce(undefined);
    renderModal(<JoinProjectModal isOpen={true} onClose={onClose} onJoin={onJoin} />);

    const modal = screen.getByTestId('join-project-modal');
    const input = screen.getByLabelText(/Collaboration Code/i) as HTMLInputElement;
    const form = input.closest('form')!;

    fireEvent.change(input, { target: { value: '   ' } });
    fireEvent.submit(form);
    expect(await within(modal).findByText('Collaboration code is required.')).toBeDefined();
    expect(onJoin).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: '  ABC123  ' } });
    fireEvent.submit(form);

    await waitFor(() => {
      expect(onJoin).toHaveBeenCalledWith('ABC123');
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });

  it('displays error message when onJoin rejects and supports close/backdrop dismissal', async () => {
    onJoin.mockRejectedValueOnce(new Error('Invalid join code'));
    renderModal(<JoinProjectModal isOpen={true} onClose={onClose} onJoin={onJoin} />);

    const modal = screen.getByTestId('join-project-modal');
    const input = screen.getByLabelText(/Collaboration Code/i);
    fireEvent.change(input, { target: { value: 'BAD999' } });
    fireEvent.click(screen.getByTestId('join-project-submit-btn'));

    expect(await within(modal).findByText('Invalid join code')).toBeDefined();
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('join-project-modal-backdrop'));
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByLabelText('Close modal'));
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
