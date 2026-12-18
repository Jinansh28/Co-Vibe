import React, { useId, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react';
import './dialog.css';

interface DialogProps {
  title: string;
  description: string;
  icon?: ReactNode;
  initialFocus: RefObject<HTMLElement>;
  busy?: boolean;
  onDismiss: () => void;
  children: ReactNode;
  footer: ReactNode;
  testId?: string;
}

export function Dialog({
  title,
  description,
  icon,
  initialFocus,
  busy = false,
  onDismiss,
  children,
  footer,
  testId,
}: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useLayoutEffect(() => {
    const dialog = ref.current!;
    const trigger = document.activeElement;
    const viewport = window.visualViewport;
    function fitViewport() {
      if (!viewport) return;
      dialog.style.setProperty('--dialog-height', viewport.height + 'px');
      dialog.style.setProperty('--dialog-top', viewport.offsetTop + 'px');
    }
    fitViewport();
    viewport?.addEventListener('resize', fitViewport);
    viewport?.addEventListener('scroll', fitViewport);
    dialog.showModal();
    initialFocus.current?.focus();
    return () => {
      viewport?.removeEventListener('resize', fitViewport);
      viewport?.removeEventListener('scroll', fitViewport);
      dialog.close();
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus();
    };
  }, [initialFocus]);
  return (
    <dialog
      ref={ref}
      className="cv-dialog"
      data-testid={testId}
      aria-modal="true"
      aria-labelledby={id + '-title'}
      aria-describedby={id + '-description'}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onDismiss();
      }}
      onClick={(event) => {
        if (busy || event.target !== event.currentTarget) return;
        const rect = event.currentTarget.getBoundingClientRect();
        if (
          event.clientX < rect.left ||
          event.clientX > rect.right ||
          event.clientY < rect.top ||
          event.clientY > rect.bottom
        )
          onDismiss();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          if (!busy) onDismiss();
          return;
        }
        if (event.key !== 'Tab') return;
        const controls = Array.from(
          event.currentTarget.querySelectorAll<HTMLElement>(
            'button:not(:disabled),input:not(:disabled),textarea:not(:disabled),select:not(:disabled),a[href],[tabindex="0"]'
          )
        ).filter((el) => el.tabIndex >= 0 && !el.closest('[hidden]'));
        const first = controls[0],
          last = controls[controls.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last?.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first?.focus();
        }
      }}
    >
      <header className="cv-dialog-header">
        <button
          className="cv-dialog-close"
          aria-label={'Close ' + title}
          type="button"
          disabled={busy}
          onClick={onDismiss}
        >
          ×
        </button>
        {icon && (
          <span className="cv-dialog-icon" aria-hidden="true">
            {icon}
          </span>
        )}
        <h2 id={id + '-title'}>{title}</h2>
        <p id={id + '-description'}>{description}</p>
      </header>
      <div className="cv-dialog-body">{children}</div>
      <footer className="cv-dialog-footer">{footer}</footer>
    </dialog>
  );
}
