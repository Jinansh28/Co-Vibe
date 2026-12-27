import { randomUUID } from 'node:crypto';
import { AIProvider, GenerateOptions, GenerateResponse, AIMessage } from './interface.js';

interface OllamaToolCall {
  id?: string;
  function: { name: string; arguments: string | Record<string, unknown> };
}

/** The model may have written arguments that cannot be read. It was told so, and may continue. */
function readArguments(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}

export class OllamaProvider implements AIProvider {
  public supportsToolCalling = true;
  private baseUrl: string;
  private defaultModel: string;

  constructor(
    baseUrl: string = 'http://127.0.0.1:11434',
    defaultModel: string = 'qwen2.5-coder:7b'
  ) {
    this.baseUrl = baseUrl;
    this.defaultModel = defaultModel;
  }

  private formatMessages(messages: AIMessage[], model: string): any[] {
    const isMultimodal = /llava|vision|vl|moondream|minicpm-v|bakllava/i.test(model);
    let hasImages = false;

    const formatted = messages.map((msg) => {
      const formattedMsg: any = {
        role: msg.role,
        content: msg.content,
      };
      if (msg.images && msg.images.length > 0) {
        hasImages = true;
        formattedMsg.images = msg.images.map((img: { mimeType?: string; data: string }) =>
          img.data.replace(/^data:[^;]+;base64,/, '')
        );
      }
      if (msg.tool_calls) {
        formattedMsg.tool_calls = msg.tool_calls.map((call) => ({
          function: {
            name: call.function.name,
            arguments: readArguments(call.function.arguments),
          },
        }));
      }
      if (msg.role === 'tool' && msg.name) formattedMsg.tool_name = msg.name;
      return formattedMsg;
    });

    if (hasImages && !isMultimodal) {
      console.warn(
        `[OllamaProvider] Model "${model}" might not support vision multimodal inputs. If requests fail, switch to a vision model (e.g. llava, qwen2-vl).`
      );
    }

    return formatted;
  }

  async generate(options: GenerateOptions): Promise<GenerateResponse> {
    const model = options.model === 'default' || !options.model ? this.defaultModel : options.model;
    const response = await fetch(`${this.baseUrl}/api/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model,
        messages: this.formatMessages(options.messages, model),
        tools: options.tools,
        stream: false,
        options: {
          temperature: options.temperature,
          num_predict: options.maxTokens,
        },
      }),
      signal: options.signal,
    });

    if (!response.ok) {
      throw new Error(`Ollama API error: ${response.status} ${response.statusText}`);
    }

    const data = await response.json();
    const calls: OllamaToolCall[] = data.message.tool_calls || [];
    const message: AIMessage = { role: 'assistant', content: data.message.content || '' };
    if (calls.length > 0) {
      message.tool_calls = calls.map((call) => ({
        id: call.id || randomUUID(),
        type: 'function',
        function: {
          name: call.function.name,
          arguments:
            typeof call.function.arguments === 'string'
              ? call.function.arguments
              : JSON.stringify(call.function.arguments),
        },
      }));
    }
    return { message, finishReason: calls.length > 0 ? 'tool_calls' : data.done_reason || 'stop' };
  }

  async *stream(options: GenerateOptions): AsyncGenerator<string, void, unknown> {
    const model = options.model === 'default' || !options.model ? this.defaultModel : options.model;
    const response = await fetch(`${this.baseUrl}/api/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model,
        messages: this.formatMessages(options.messages, model),
        tools: options.tools,
        stream: true,
        options: {
          temperature: options.temperature,
          num_predict: options.maxTokens,
        },
      }),
      signal: options.signal,
    });

    if (!response.ok) {
      throw new Error(`Ollama API error: ${response.status} ${response.statusText}`);
    }

    if (!response.body) {
      throw new Error('No response body');
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');

    let buffer = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const parsed = JSON.parse(line);
          if (parsed.message?.content) {
            yield parsed.message.content;
          }
        } catch (e) {
          console.error('Error parsing Ollama stream chunk:', e);
        }
      }
    }
  }
}
