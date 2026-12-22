import { useLayoutEffect, useRef } from 'react';
import { stripAnsi } from './testOutput.js';
import type { TerminalLine } from './useTerminalStore.js';

export function TerminalOutput({
  lines,
  sessionKey,
  visible,
  empty,
}: {
  lines: TerminalLine[];
  sessionKey: string;
  visible: boolean;
  empty: React.ReactNode;
}) {
  const output = useRef<HTMLDivElement>(null);
  const positions = useRef(new Map<string, { top: number; follow: boolean }>());
  useLayoutEffect(() => {
    const element = output.current;
    if (!element || !visible) return;
    const position = positions.current.get(sessionKey);
    element.scrollTop = position && !position.follow ? position.top : element.scrollHeight;
  }, [sessionKey, visible, lines]);
  return (
    <div
      className="td-output"
      ref={output}
      tabIndex={0}
      aria-label="Process output"
      onScroll={(event) => {
        if (!visible) return;
        const element = event.currentTarget;
        positions.current.set(sessionKey, {
          top: element.scrollTop,
          follow: element.scrollHeight - element.scrollTop - element.clientHeight < 28,
        });
      }}
    >
      {lines.length === 0 ? (
        empty
      ) : (
        <pre>
          {lines.map((line, index) => (
            <span key={index} className={'td-line td-' + line.stream}>
              {line.stream === 'exit'
                ? '\n[Process exited with code ' + (line.exitCode ?? 'unknown') + ']\n'
                : stripAnsi(line.chunk || '')}
            </span>
          ))}
        </pre>
      )}
    </div>
  );
}
