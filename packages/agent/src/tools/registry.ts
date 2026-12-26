import { z } from 'zod';
import { redactSecrets } from '@co-vibe/security';
import type { AITool } from '../model/interface.js';

export interface ToolDefinition<T extends z.ZodTypeAny = z.ZodType<any>> {
  name: string;
  description: string;
  schema: T;
  /** `null` if the tool ends by itself in time. The signal still ends it. */
  timeoutMs: number | null;
  /** The signal ends when the task is cancelled or the time limit has passed. */
  execute: (args: z.infer<T>, context?: { signal?: AbortSignal }) => Promise<string>;
}

/** The part of Zod's documented `_zod.def` that tool parameters use. */
interface SchemaDef {
  type: string;
  shape?: Record<string, z.ZodTypeAny>;
  element?: z.ZodTypeAny;
  innerType?: z.ZodTypeAny;
  entries?: Record<string, string | number>;
  values?: readonly unknown[];
}
const defOf = (schema: z.ZodTypeAny) => schema._zod?.def as unknown as SchemaDef | undefined;

function unwrapOptionalSchema(schema: z.ZodTypeAny): {
  inner: z.ZodTypeAny;
  optional: boolean;
  description?: string;
} {
  let current = schema;
  let optional = false;
  let description = current.description;

  for (;;) {
    const def = defOf(current);
    if (!def?.innerType || !['optional', 'default', 'nullable'].includes(def.type)) break;
    if (def.type !== 'nullable') optional = true;
    current = def.innerType;
    description ||= current.description;
  }

  return { inner: current, optional, description };
}

/**
 * Converts a Zod schema into a plain JSON Schema object for LLM tool declarations. Zod's own
 * converter adds keywords, such as `$schema`, that not every provider accepts.
 */
export function zodSchemaToJsonSchema(schema: z.ZodTypeAny): Record<string, unknown> {
  const customJsonSchema = (schema as unknown as { jsonSchema?: Record<string, unknown> })
    .jsonSchema;
  if (customJsonSchema && typeof customJsonSchema === 'object') {
    return customJsonSchema;
  }

  const { inner, description } = unwrapOptionalSchema(schema);
  const def = defOf(inner);
  const result: Record<string, unknown> = {};

  switch (def?.type) {
    case 'object': {
      const properties: Record<string, unknown> = {};
      const required: string[] = [];

      for (const [key, fieldSchema] of Object.entries(def.shape ?? {})) {
        const unwrapped = unwrapOptionalSchema(fieldSchema);
        properties[key] = zodSchemaToJsonSchema(fieldSchema);
        if (!unwrapped.optional) {
          required.push(key);
        }
      }

      result.type = 'object';
      result.properties = properties;
      if (required.length > 0) {
        result.required = required;
      }
      break;
    }
    case 'string':
      result.type = 'string';
      break;
    case 'number':
      result.type = 'number';
      break;
    case 'boolean':
      result.type = 'boolean';
      break;
    case 'array':
      result.type = 'array';
      result.items = def.element ? zodSchemaToJsonSchema(def.element) : {};
      break;
    case 'enum':
      result.type = 'string';
      result.enum = Object.values(def.entries ?? {});
      break;
    case 'literal': {
      const values = [...(def.values ?? [])];
      const kind = typeof values[0];
      result.type = kind === 'number' || kind === 'boolean' ? kind : 'string';
      result.enum = values;
      break;
    }
    default:
      result.type = 'object';
      result.properties = {};
      break;
  }

  if (description) {
    result.description = description;
  }

  return result;
}

export class ToolRegistry {
  private tools: Map<string, ToolDefinition> = new Map();
  /** Includes tools whose time limit has passed but which have not stopped yet. */
  private running = new Set<Promise<string>>();
  private readonly policy?: (tool: string) => 'automatic' | 'approval' | 'refused';

  /** The policy sees the name of the tool that would run, not the name that the model used. */
  constructor(options: { policy?: (tool: string) => 'automatic' | 'approval' | 'refused' } = {}) {
    this.policy = options.policy;
  }

  register(tool: ToolDefinition) {
    this.tools.set(tool.name, tool);
  }

  getTool(name: string): ToolDefinition | undefined {
    return this.tools.get(name);
  }

  getTools(): ToolDefinition[] {
    return Array.from(this.tools.values());
  }

  toAITools(): AITool[] {
    return this.getTools().map((t) => ({
      type: 'function' as const,
      function: {
        name: t.name,
        description: t.description,
        parameters: zodSchemaToJsonSchema(t.schema),
      },
    }));
  }

  /** Resolves when no tool is running any more. */
  async settled(): Promise<void> {
    while (this.running.size) await Promise.all(this.running);
  }

  /** Throws if the signal has ended, but only after a tool that was running has stopped. */
  async executeTool(name: string, args: unknown, signal?: AbortSignal): Promise<string> {
    signal?.throwIfAborted();
    const cleanName = name.includes(':') ? name.split(':').pop()! : name;
    const tool = this.tools.get(name) || this.tools.get(cleanName);
    if (!tool) {
      return `Error: Tool ${name} not found in registry.`;
    }
    if (this.policy?.(tool.name) === 'refused') return `Error: Tool ${tool.name} is not allowed.`;

    const validationResult = tool.schema.safeParse(args);
    if (!validationResult.success) {
      return `Error: Tool input validation failed.\n${validationResult.error.message}`;
    }

    const limit = new AbortController();
    const running = (async () => {
      try {
        const context = {
          signal: signal ? AbortSignal.any([signal, limit.signal]) : limit.signal,
        };
        return redactSecrets(await tool.execute(validationResult.data, context));
      } catch (error) {
        return redactSecrets(`Error: ${error instanceof Error ? error.message : String(error)}`);
      }
    })();
    this.running.add(running);
    void running.then(() => this.running.delete(running));

    let timer: ReturnType<typeof setTimeout> | undefined;
    const { timeoutMs } = tool;
    const late = new Promise<string>((resolve) => {
      if (timeoutMs === null) return;
      timer = setTimeout(() => {
        const message = `Tool execution exceeded timeout of ${timeoutMs}ms.`;
        limit.abort(new Error(message));
        resolve(`Error: ${message}`);
      }, timeoutMs);
    });
    const result = await Promise.race([running, late]);
    clearTimeout(timer);
    signal?.throwIfAborted();
    return result;
  }
}
