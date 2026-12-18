import { useLayoutEffect, useRef } from 'react';
import { DiffViewer, type DiffViewerProps } from './DiffViewer.js';
import type { DiffData } from './reviewModel.js';
export type { DiffData } from './reviewModel.js';

export interface DiffReviewModalProps extends Omit<DiffViewerProps, keyof DiffData | 'onClose'> {
  diffData: DiffData;
  onClose: () => void;
}

export function DiffReviewModal({ diffData, onClose, ...props }: DiffReviewModalProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const busy = useRef(false);
  useLayoutEffect(() => {
    const element = dialog.current;
    const previous = document.activeElement;
    if (element && typeof element.showModal === 'function') element.showModal();
    else element?.setAttribute('open', '');
    return () => {
      if (element?.open && typeof element.close === 'function') element.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);
  const close = () => {
    if (!busy.current) onClose();
  };
  return (
    <dialog
      className="rv-modal"
      data-testid="diff-review-modal"
      aria-labelledby="review-title"
      ref={dialog}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          close();
        }
      }}
    >
      <DiffViewer
        key={diffData.changeSetId}
        {...diffData}
        {...props}
        onClose={close}
        onBusyChange={(value) => {
          busy.current = value;
          props.onBusyChange?.(value);
        }}
      />
    </dialog>
  );
}
