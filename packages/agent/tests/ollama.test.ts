import { describe, it, expect, vi, beforeEach } from 'vitest';
import { OllamaProvider } from '../src/model/ollama.js';
import { MockAIProvider } from '../src/model/mock.js';

describe('OllamaProvider', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('generates a response', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        message: { role: 'assistant', content: 'Hello!' },
        done_reason: 'stop',
      }),
    });

    const provider = new OllamaProvider('http://localhost:11434');
    const response = await provider.generate({
      model: 'llama3',
      messages: [{ role: 'user', content: 'Hi' }],
    });

    expect(response.message.content).toBe('Hello!');
    expect(response.finishReason).toBe('stop');
  });

  it('formats messages with images for multimodal model', async () => {
    let capturedBody: any;
    global.fetch = vi.fn().mockImplementation(async (_url: string, init: any) => {
      capturedBody = JSON.parse(init.body);
      return {
        ok: true,
        json: async () => ({
          message: { role: 'assistant', content: 'Image analyzed.' },
          done_reason: 'stop',
        }),
      };
    });

    const provider = new OllamaProvider('http://localhost:11434');
    await provider.generate({
      model: 'llava:7b',
      messages: [
        {
          role: 'user',
          content: 'Analyze this UI',
          images: [
            {
              mimeType: 'image/png',
              data: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
            },
          ],
        },
      ],
    });

    expect(capturedBody).toBeDefined();
    expect(capturedBody.messages[0].images).toEqual([
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    ]);
  });

  it('streams a response', async () => {
    const encoder = new TextEncoder();
    const chunks = [
      JSON.stringify({ message: { content: 'Hello ' }, done: false }) + '\n',
      JSON.stringify({ message: { content: 'World!' }, done: true }) + '\n',
    ];

    let chunkIndex = 0;
    const mockReader = {
      read: async () => {
        if (chunkIndex < chunks.length) {
          return { done: false, value: encoder.encode(chunks[chunkIndex++]) };
        }
        return { done: true, value: undefined };
      },
    };

    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      body: { getReader: () => mockReader },
    });

    const provider = new OllamaProvider('http://localhost:11434');
    const stream = provider.stream({
      model: 'llama3',
      messages: [{ role: 'user', content: 'Hi' }],
    });

    let result = '';
    for await (const chunk of stream) {
      result += chunk;
    }

    expect(result).toBe('Hello World!');
  });

  it('handles default model fallback, tool calls, non-multimodal warnings, and API/stream errors', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    global.fetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        message: {
          role: 'assistant',
          content: '',
          tool_calls: [{ function: { name: 'read_file', arguments: { path: 'fixture.txt' } } }],
        },
        done_reason: 'stop',
      }),
    });

    const provider = new OllamaProvider();
    const res = await provider.generate({
      model: 'default',
      messages: [
        {
          role: 'user',
          content: 'Check image and tools',
          images: [{ mimeType: 'image/png', data: 'abc' }],
          tool_calls: [
            {
              id: 'prev',
              type: 'function',
              function: { name: 'read_file', arguments: '{"path":"fixture.txt"}' },
            },
          ],
        },
      ],
    });
    expect(res.finishReason).toBe('tool_calls');
    expect(res.message.tool_calls?.[0]).toMatchObject({
      id: expect.any(String),
      function: { name: 'read_file', arguments: '{"path":"fixture.txt"}' },
    });
    const request = JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string);
    expect(request.messages[0].tool_calls[0].function.arguments).toEqual({ path: 'fixture.txt' });
    expect(warnSpy).toHaveBeenCalled();

    global.fetch = vi.fn().mockResolvedValueOnce({
      ok: false,
      status: 500,
      statusText: 'Internal Server Error',
    });
    await expect(
      provider.generate({ model: 'qwen', messages: [{ role: 'user', content: 'hi' }] })
    ).rejects.toThrow('Ollama API error: 500 Internal Server Error');

    global.fetch = vi.fn().mockResolvedValueOnce({
      ok: false,
      status: 503,
      statusText: 'Service Unavailable',
    });
    const badStream = provider.stream({
      model: 'default',
      messages: [{ role: 'user', content: 'hi' }],
    });
    await expect(badStream.next()).rejects.toThrow('Ollama API error: 503 Service Unavailable');

    global.fetch = vi.fn().mockResolvedValueOnce({ ok: true, body: null });
    const noBodyStream = provider.stream({
      model: 'default',
      messages: [{ role: 'user', content: 'hi' }],
    });
    await expect(noBodyStream.next()).rejects.toThrow('No response body');

    const encoder = new TextEncoder();
    let idx = 0;
    const chunks = ['\n{bad-json\n' + JSON.stringify({ message: { content: 'ok' } }) + '\n'];
    global.fetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      body: {
        getReader: () => ({
          read: async () =>
            idx < chunks.length
              ? { done: false, value: encoder.encode(chunks[idx++]) }
              : { done: true, value: undefined },
        }),
      },
    });
    let collected = '';
    for await (const c of provider.stream({
      model: 'qwen',
      messages: [{ role: 'user', content: 'hi' }],
    })) {
      collected += c;
    }
    expect(collected).toBe('ok');
    expect(errSpy).toHaveBeenCalled();
  });
});

describe('MockAIProvider', () => {
  it('returns mock responses', async () => {
    const provider = new MockAIProvider();
    provider.setMockResponse(['Test 1']);

    const response = await provider.generate({
      model: 'mock',
      messages: [],
    });

    expect(response.message.content).toBe('Test 1');
  });

  it('streams mock responses', async () => {
    const provider = new MockAIProvider();
    provider.setMockResponse(['Chunk1 Chunk2']);

    const stream = provider.stream({
      model: 'mock',
      messages: [],
    });

    let result = '';
    for await (const chunk of stream) {
      result += chunk;
    }

    expect(result).toBe('Chunk1 Chunk2 ');
  });
});
