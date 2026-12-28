import * as Y from 'yjs';
import { MonacoBinding } from 'y-monaco';
import type { editor, IDisposable, IPosition } from 'monaco-editor';
import type { Awareness } from 'y-protocols/awareness';
import { lineEndingOf, unifyLineEndings } from './lineEndings.js';
import { presenceName, presenceColorIndex, presenceColors } from './presencePresentation.js';

interface RemoteWidget {
  widget: editor.IContentWidget;
  node: HTMLElement;
  position: IPosition;
  hideTimer?: ReturnType<typeof setTimeout>;
}
export class YjsMonacoAdapter {
  private binding: MonacoBinding | null = null;
  private model: editor.ITextModel | null = null;
  private decorations: editor.IEditorDecorationsCollection | null = null;
  private widgets = new Map<number, RemoteWidget>();
  private cursor: IDisposable | null = null;
  private updatingReadOnly = false;
  private checkingLines = false;

  constructor(
    private yText: Y.Text,
    private editorInstance: editor.IStandaloneCodeEditor,
    private awareness: Awareness,
    private path?: string,
    private readOnly = false
  ) {}

  public bind() {
    const model = this.editorInstance.getModel();
    if (!model) throw new Error('Monaco editor instance does not have a model attached.');
    this.model = model;
    if (this.readOnly) this.updateReadOnly();
    else this.connect(model);
    this.decorations = this.editorInstance.createDecorationsCollection();
    this.awareness.on('change', this.renderPresence);
    this.yText.observe(this.onTextChange);
    this.cursor = this.editorInstance.onDidChangeCursorSelection(this.publishSelection);
    if (this.path) this.awareness.setLocalStateField('activeFile', this.path);
    this.publishSelection();
    this.renderPresence();
  }

  /**
   * The binding compares positions, so the model and the shared text need the same line endings.
   * Monaco chooses them for each computer, and a new file on Windows gets others than on Linux.
   */
  private connect(model: editor.ITextModel) {
    this.binding?.destroy();
    this.binding = null;
    if (lineEndingOf(this.yText.toString()) === 'mixed') unifyLineEndings(this.yText);
    const text = this.yText.toString();
    if (model.getValue() !== text) model.setValue(text);
    // After the text, because Monaco chooses again when it is set. 0 is `\n`, and 1 is `\r\n`.
    const wanted = lineEndingOf(text) === '\r\n' ? 1 : 0;
    if (model.getEndOfLineSequence() !== wanted) model.setEOL(wanted);
    this.binding = new MonacoBinding(this.yText, model, new Set([this.editorInstance]));
  }

  /** Somebody inserted other line endings, for example with a page from before this check. */
  private checkLines(event: Y.YTextEvent) {
    const model = this.model;
    if (!model || this.checkingLines) return;
    const own = model.getEOL();
    const differs = event.delta.some(
      ({ insert }) =>
        typeof insert === 'string' && /[\r\n]/.test(insert) && lineEndingOf(insert) !== own
    );
    if (!differs) return;
    this.checkingLines = true;
    // After this change was handled everywhere, and before anybody can type.
    queueMicrotask(() => {
      this.checkingLines = false;
      if (this.model !== model || model.isDisposed()) return;
      const position = this.editorInstance.getPosition?.();
      this.connect(model);
      if (position && this.editorInstance.getModel() === model)
        this.editorInstance.setPosition(position);
    });
  }

  private updateReadOnly(event?: Y.YTextEvent) {
    const model = this.model;
    if (!model || model.isDisposed() || model.getValue() === this.yText.toString()) return;
    if (!event) {
      model.setValue(this.yText.toString());
      return;
    }
    // Apply only incoming document changes. Retain the viewer's Yjs-relative
    // selection and suppress intermediate cursor broadcasts during model edits.
    const selection = this.awareness.getLocalState()?.selection;
    this.updatingReadOnly = true;
    try {
      let index = 0;
      for (const change of event.delta) {
        if (change.retain !== undefined) {
          index += change.retain;
          continue;
        }
        const start = model.getPositionAt(index);
        const end = model.getPositionAt(index + (change.delete || 0));
        const insert = typeof change.insert === 'string' ? change.insert : '';
        model.applyEdits([
          {
            range: {
              startLineNumber: start.lineNumber,
              startColumn: start.column,
              endLineNumber: end.lineNumber,
              endColumn: end.column,
            },
            text: insert,
            forceMoveMarkers: true,
          },
        ]);
        index += insert.length;
      }
      if (model.getValue() !== this.yText.toString()) model.setValue(this.yText.toString());
      if (selection && this.yText.doc) {
        const anchor = Y.createAbsolutePositionFromRelativePosition(
          selection.anchor,
          this.yText.doc
        );
        const head = Y.createAbsolutePositionFromRelativePosition(selection.head, this.yText.doc);
        if (anchor?.type === this.yText && head?.type === this.yText) {
          const start = model.getPositionAt(anchor.index);
          const end = model.getPositionAt(head.index);
          this.editorInstance.setSelection({
            selectionStartLineNumber: start.lineNumber,
            selectionStartColumn: start.column,
            positionLineNumber: end.lineNumber,
            positionColumn: end.column,
          });
        }
      }
    } finally {
      this.updatingReadOnly = false;
    }
    this.publishSelection();
  }

  private onTextChange = (event: Y.YTextEvent) => {
    if (this.readOnly) this.updateReadOnly(event);
    else this.checkLines(event);
    this.renderPresence();
  };

  private publishSelection = () => {
    if (this.updatingReadOnly) return;
    const model = this.model;
    const selection = this.editorInstance.getSelection();
    if (!model || model !== this.editorInstance.getModel() || !selection) return;
    const anchor = Y.createRelativePositionFromTypeIndex(
      this.yText,
      model.getOffsetAt(selection.getSelectionStart())
    );
    const head = Y.createRelativePositionFromTypeIndex(
      this.yText,
      model.getOffsetAt(selection.getPosition())
    );
    this.awareness.setLocalStateField('selection', { anchor, head });
  };

  private revealLabel(entry: RemoteWidget) {
    clearTimeout(entry.hideTimer);
    entry.node.dataset.active = 'true';
    entry.hideTimer = setTimeout(() => {
      entry.node.dataset.active = 'false';
    }, 5000);
  }

  private renderPresence = () => {
    const model = this.model;
    if (!model || model.isDisposed() || model !== this.editorInstance.getModel() || !this.yText.doc)
      return;
    const decorations: editor.IModelDeltaDecoration[] = [];
    const visible = new Set<number>();
    const states = this.awareness.getStates();
    const colors = presenceColors(states);
    for (const [id, state] of states) {
      if (
        id === this.awareness.clientID ||
        !state.selection ||
        typeof state.user?.name !== 'string'
      )
        continue;
      if (this.path && state.activeFile && state.activeFile !== this.path) continue;
      try {
        const anchor = Y.createAbsolutePositionFromRelativePosition(
          state.selection.anchor,
          this.yText.doc
        );
        const head = Y.createAbsolutePositionFromRelativePosition(
          state.selection.head,
          this.yText.doc
        );
        if (!anchor || !head || anchor.type !== this.yText || head.type !== this.yText) continue;
        const start = model.getPositionAt(Math.min(anchor.index, head.index));
        const end = model.getPositionAt(Math.max(anchor.index, head.index));
        const caret = model.getPositionAt(head.index);
        const color =
          'cv-remote-' + (colors.get(id) ?? presenceColorIndex(presenceName(state.user.name)));
        const range = {
          startLineNumber: start.lineNumber,
          startColumn: start.column,
          endLineNumber: end.lineNumber,
          endColumn: end.column,
        };
        if (anchor.index !== head.index)
          decorations.push({ range, options: { className: 'cv-remote-selection ' + color } });
        decorations.push({
          range: {
            startLineNumber: caret.lineNumber,
            startColumn: caret.column,
            endLineNumber: caret.lineNumber,
            endColumn: caret.column,
          },
          options: { beforeContentClassName: 'cv-remote-caret ' + color, showIfCollapsed: true },
        });
        visible.add(id);
        const name = presenceName(state.user.name);
        const current = this.widgets.get(id);
        if (current) {
          current.node.textContent = name;
          current.node.className = 'cv-remote-label ' + color;
          if (
            current.position.lineNumber !== caret.lineNumber ||
            current.position.column !== caret.column
          ) {
            current.position = caret;
            this.editorInstance.layoutContentWidget(current.widget);
            this.revealLabel(current);
          }
        } else {
          const node = document.createElement('span');
          node.className = 'cv-remote-label ' + color;
          node.textContent = name;
          const entry: RemoteWidget = {
            node,
            position: caret,
            widget: {
              getId: () => 'co-vibe.remote-' + id,
              getDomNode: () => node,
              getPosition: () => ({ position: entry.position, preference: [1, 2] }),
            },
          };
          this.widgets.set(id, entry);
          this.editorInstance.addContentWidget(entry.widget);
          this.revealLabel(entry);
        }
      } catch {
        // A malformed or obsolete peer selection is ignored.
      }
    }
    for (const [id, entry] of this.widgets) {
      if (!visible.has(id)) {
        clearTimeout(entry.hideTimer);
        this.editorInstance.removeContentWidget(entry.widget);
        this.widgets.delete(id);
      }
    }
    this.decorations?.set(decorations);
  };

  public destroy() {
    if (!this.model) return;
    this.awareness.off('change', this.renderPresence);
    this.yText.unobserve(this.onTextChange);
    this.cursor?.dispose();
    this.cursor = null;
    this.decorations?.clear();
    this.decorations = null;
    for (const { widget, hideTimer } of this.widgets.values()) {
      clearTimeout(hideTimer);
      this.editorInstance.removeContentWidget(widget);
    }
    this.widgets.clear();
    if (this.awareness.getLocalState()) {
      this.awareness.setLocalStateField('selection', null);
      if (this.path) this.awareness.setLocalStateField('activeFile', null);
    }
    this.binding?.destroy();
    this.binding = null;
    this.model = null;
  }
}
