import { AgentTaskProgressPayloadSchema, type AgentTaskProgressPayload } from '@co-vibe/protocol';
import type { CodeSnippetAttachment, VisualAttachment } from './AgentPanel.js';
import type { ConversationEntry } from './agentHistory.js';

const ProgressSchema = AgentTaskProgressPayloadSchema.omit({ taskId: true, runId: true });

export function buildAgentPrompt(
  text: string,
  snippet: CodeSnippetAttachment | null,
  conversations: ConversationEntry[]
) {
  const prior = conversations
    .filter((entry) => entry.role === 'user' || entry.role === 'assistant')
    .slice(-8)
    .map((entry) => entry.role + ': ' + entry.content)
    .join('\n')
    .slice(-12000);
  const code = snippet
    ? '[Code Snippet: ' +
      snippet.filePath +
      ':L' +
      snippet.startLine +
      '-L' +
      snippet.endLine +
      ']\n```\n' +
      snippet.code +
      '\n```\n\n'
    : '';
  return (
    (prior ? 'Previous conversation for context:\n' + prior + '\n\nCurrent request:\n' : '') +
    code +
    text
  );
}

export function makeRunRequest(
  text: string,
  taskId: string,
  runId: string,
  snippet: CodeSnippetAttachment | null,
  attachment: VisualAttachment | null,
  conversations: ConversationEntry[]
) {
  return {
    prompt: buildAgentPrompt(text, snippet, conversations),
    taskId,
    runId,
    ...(snippet ? { snippet } : {}),
    ...(attachment
      ? { image: { mimeType: attachment.mimeType || 'image/png', base64: attachment.base64 } }
      : {}),
  };
}

/** Consume newline-delimited progress, including a final line without a newline. */
export async function readAgentProgress(
  body: ReadableStream<Uint8Array>,
  taskId: string,
  runId: string,
  receive: (event: AgentTaskProgressPayload) => void
) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const consume = (line: string) => {
    if (!line.trim()) return;
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch {
      throw new Error('The runtime returned an invalid progress record.');
    }
    if (
      !raw ||
      typeof raw !== 'object' ||
      !('taskId' in raw) ||
      !('runId' in raw) ||
      raw.taskId !== taskId ||
      raw.runId !== runId
    ) {
      throw new Error('The runtime returned progress for a different task or run.');
    }
    const parsed = ProgressSchema.safeParse(raw);
    if (!parsed.success) throw new Error('The runtime returned an unsupported progress record.');
    receive({ ...parsed.data, taskId, runId });
  };
  try {
    while (true) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) consume(line);
      if (done) {
        consume(buffer);
        break;
      }
    }
  } finally {
    reader.releaseLock();
  }
}
