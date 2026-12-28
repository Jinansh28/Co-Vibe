import type * as Y from 'yjs';

/** Monaco keeps a text with one kind of line ending, and this is the one that `text` has. */
export function lineEndingOf(text: string): '\n' | '\r\n' | 'mixed' {
  if (!text.includes('\r')) return '\n';
  return /\r(?!\n)|(?<!\r)\n/.test(text) ? 'mixed' : '\r\n';
}

/**
 * Gives a mixed text the line ending `\n`. If two people do this at the same moment, both delete
 * the same characters, so the result is the same. Inserting `\r` instead would add it twice.
 */
export function unifyLineEndings(text: Y.Text): void {
  const content = text.toString();
  const change = () => {
    for (let at = content.length - 1; at >= 0; at--) {
      if (content[at] !== '\r') continue;
      text.delete(at, 1);
      // A single `\r` is a line ending of its own.
      if (content[at + 1] !== '\n') text.insert(at, '\n');
    }
  };
  if (text.doc) text.doc.transact(change);
  else change();
}
