import type { CodeSnippetAttachment, VisualAttachment } from './AgentPanel.js';
import { SnapshotImage } from './ToolTimeline.js';

interface ComposerProps {
  prompt: string;
  onPrompt: (value: string) => void;
  attachment: VisualAttachment | null;
  snippet: CodeSnippetAttachment | null;
  onRemoveAttachment: () => void;
  onRemoveSnippet: () => void;
  onSend: () => void;
  onStop: () => void;
  disabled: boolean;
  executing: boolean;
  cancelling: boolean;
  readOnly: boolean;
  error: string;
  continuing: boolean;
}

export function AgentComposer({
  prompt,
  onPrompt,
  attachment,
  snippet,
  onRemoveAttachment,
  onRemoveSnippet,
  onSend,
  onStop,
  disabled,
  executing,
  cancelling,
  readOnly,
  error,
  continuing,
}: ComposerProps) {
  return (
    <form
      className="ag-composer"
      onSubmit={(event) => {
        event.preventDefault();
        onSend();
      }}
    >
      {error && (
        <div className="ag-composer-error" role="alert">
          {error}
        </div>
      )}
      <div className="ag-compose-box">
        {attachment && (
          <div className="ag-attachment" data-testid="agent-attachment-badge">
            <SnapshotImage
              image={attachment}
              className="ag-attachment-thumbnail"
              testId="agent-attachment-thumbnail"
            />
            <div className="ag-attachment-info">
              <strong data-testid="agent-attachment-text" title={attachment.filePath}>
                Snapshot: {attachment.filePath}
              </strong>
              <small>Vision-capable model required</small>
            </div>
            <button
              type="button"
              disabled={executing}
              className="ag-icon-button"
              aria-label="Remove attachment"
              data-testid="remove-attachment-btn"
              onClick={onRemoveAttachment}
            >
              ×
            </button>
          </div>
        )}
        {snippet && (
          <div className="ag-attachment" data-testid="agent-snippet-badge">
            <span aria-hidden="true" className="ag-code-icon">
              &lt;/&gt;
            </span>
            <details className="ag-attachment-info ag-snippet-details">
              <summary data-testid="agent-snippet-text" title={snippet.filePath}>
                {snippet.filePath} · L{snippet.startLine}–L{snippet.endLine}
              </summary>
              <pre>{snippet.code}</pre>
            </details>
            <button
              type="button"
              disabled={executing}
              className="ag-icon-button"
              aria-label="Remove code snippet"
              data-testid="remove-snippet-btn"
              onClick={onRemoveSnippet}
            >
              ×
            </button>
          </div>
        )}
        <textarea
          aria-label="Agent prompt"
          value={prompt}
          onChange={(event) => onPrompt(event.target.value)}
          disabled={disabled}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              onSend();
            }
          }}
          placeholder={
            readOnly
              ? 'Read-only workspace access'
              : continuing
                ? 'Continue this conversation…'
                : 'Describe a coding task…'
          }
          rows={3}
        />
        <div className="ag-compose-actions">
          <div className="ag-mode" title="The runtime supports one tool-enabled agent mode">
            <span aria-hidden="true">✦</span> Agent
          </div>
          {executing && (
            <button
              type="button"
              className="ag-stop"
              data-testid="agent-stop-button"
              disabled={cancelling}
              onClick={onStop}
            >
              {cancelling ? 'Stopping…' : 'Stop'}
            </button>
          )}
          <button
            className="ag-send"
            type="submit"
            aria-label="Send prompt"
            disabled={disabled || !prompt.trim()}
          >
            {executing ? (
              'Running...'
            ) : (
              <>
                Send <span aria-hidden="true">↑</span>
              </>
            )}
          </button>
        </div>
      </div>
      <small className="ag-compose-hint">
        {readOnly
          ? 'Edit access required for agent execution.'
          : executing
            ? cancelling
              ? 'Waiting for the agent to confirm that it has stopped.'
              : 'The task continues if you hide the panel.'
            : 'Enter to send · Shift + Enter for a new line'}
      </small>
    </form>
  );
}
