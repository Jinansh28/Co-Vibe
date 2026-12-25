import type { AIMessage, GenerateResponse } from './model/interface.js';

/** How many times the model may answer before the agent stops. */
export const MAX_STEPS = 5;

export interface Answer {
  text: string;
  /** Why the work may be unfinished. */
  incomplete?: string;
}

/** What the person reads at the end. The output of a tool is never shown as the answer. */
export function finalAnswer(messages: AIMessage[], last: GenerateResponse | undefined): Answer {
  const text = last?.message.content ?? '';
  const incomplete =
    last?.finishReason === 'tool_calls'
      ? `The agent reached its limit of ${MAX_STEPS} steps, so its work may be incomplete.`
      : last?.finishReason === 'length'
        ? 'The answer was cut off at its length limit, so the work may be incomplete.'
        : undefined;
  if (incomplete) return { text: [text, incomplete].filter(Boolean).join('\n\n'), incomplete };
  if (!text && !messages.some(({ role }) => role === 'tool'))
    throw new Error('The AI model gave an empty answer, so nothing was done.');
  return { text };
}
