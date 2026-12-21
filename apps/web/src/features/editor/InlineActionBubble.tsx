import React, { useState, useEffect, useRef } from 'react';

export interface InlineActionBubbleProps {
  filePath: string;
  autofocus?: boolean;
  selectedText: string;
  startLine: number;
  endLine: number;
  position: { top: number; left: number };
  onSubmit: (prompt: string, actionType?: 'explain' | 'refactor' | 'test' | 'custom') => void;
  onClose: (restoreFocus?: boolean) => void;
}

export const InlineActionBubble: React.FC<InlineActionBubbleProps> = ({
  filePath,
  autofocus = true,
  selectedText,
  startLine,
  endLine,
  position,
  onSubmit,
  onClose,
}) => {
  const [prompt, setPrompt] = useState('');
  const bubbleRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Focus input on mount
  useEffect(() => {
    if (autofocus) inputRef.current?.focus();
  }, [autofocus]);

  // Dismiss on Escape key
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [onClose]);

  // Dismiss on click outside bubble
  useEffect(() => {
    const handleMouseDown = (e: MouseEvent) => {
      if (bubbleRef.current && !bubbleRef.current.contains(e.target as Node)) {
        onClose(false);
      }
    };
    document.addEventListener('mousedown', handleMouseDown);
    return () => {
      document.removeEventListener('mousedown', handleMouseDown);
    };
  }, [onClose]);

  const handleSubmitCustom = () => {
    const trimmed = prompt.trim();
    if (!trimmed) return;
    onSubmit(trimmed, 'custom');
  };

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleSubmitCustom();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    }
  };

  return (
    <div
      ref={bubbleRef}
      data-testid="inline-action-bubble"
      role="dialog"
      aria-label="AI Code Action"
      className="ed-inline"
      style={
        {
          '--ed-inline-top': position.top + 'px',
          '--ed-inline-left': position.left + 'px',
        } as React.CSSProperties
      }
    >
      <header>
        <span data-testid="inline-action-badge" title={filePath}>
          {filePath} · Lines {startLine}-{endLine}
        </span>
        <button
          type="button"
          onClick={() => onClose()}
          aria-label="Close"
          title="Close (Esc)"
          data-testid="inline-action-close-btn"
        >
          ×
        </button>
      </header>
      <input
        ref={inputRef}
        data-testid="inline-action-input"
        aria-label="Ask AI about selection"
        type="text"
        value={prompt}
        onChange={(e) => setPrompt(e.target.value)}
        onKeyDown={handleInputKeyDown}
        placeholder="Ask AI about this code or choose an action below..."
      />
      <div data-testid="inline-action-pills" className="ed-inline-actions">
        <button
          type="button"
          data-testid="quick-action-explain"
          onClick={() =>
            onSubmit('Explain what this code does and highlight edge cases.', 'explain')
          }
        >
          Explain
        </button>
        <button
          type="button"
          data-testid="quick-action-refactor"
          onClick={() =>
            onSubmit(
              'Refactor this code to clean, idiomatic TypeScript with strict types and error handling.',
              'refactor'
            )
          }
        >
          Refactor
        </button>
        <button
          type="button"
          data-testid="quick-action-test"
          onClick={() =>
            onSubmit(
              'Generate comprehensive unit tests using vitest for this selected code.',
              'test'
            )
          }
        >
          Unit Tests
        </button>
        <button
          type="button"
          onClick={() => onSubmit('Identify and fix issues in the selected code.', 'custom')}
        >
          Fix
        </button>
      </div>
      <footer data-testid="inline-action-hints">
        <span>
          <kbd>Esc</kbd> to close · <kbd>↵</kbd> to submit
        </span>
        {prompt.trim() && (
          <button type="button" data-testid="inline-action-submit-btn" onClick={handleSubmitCustom}>
            Ask AI
          </button>
        )}
      </footer>
    </div>
  );
};
export default InlineActionBubble;
