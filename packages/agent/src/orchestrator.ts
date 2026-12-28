import { noteWrittenFile } from './writtenFiles.js';
import { finalAnswer, MAX_STEPS } from './answer.js';
import { AIProvider, AIMessage, GenerateResponse } from './model/interface.js';
import { ToolRegistry } from './tools/registry.js';
import { AgentStateMachine } from './state-machine.js';
import { ContextRetriever } from '@co-vibe/context';
import { AgentTaskProgressPayload } from '@co-vibe/protocol';
import { isSensitiveWorkspacePath, redactSecrets } from '@co-vibe/security';
import { TestResult, withoutTests } from './validation.js';
import { runRepairLoop } from './repair.js';

export interface OrchestratorOptions {
  provider: AIProvider;
  toolRegistry: ToolRegistry;
  stateMachine: AgentStateMachine;
  contextRetriever: ContextRetriever;
  onProgress?: (progress: AgentTaskProgressPayload) => void;
  taskId: string;
  runId: string;
  workspaceFiles: Map<string, string>;
  validateTask?: () => Promise<TestResult>;
  /** Cancels the task. Nothing new starts after it has ended. */
  signal?: AbortSignal;
}

export class AgentOrchestrator {
  private provider: AIProvider;
  private toolRegistry: ToolRegistry;
  private stateMachine: AgentStateMachine;
  private contextRetriever: ContextRetriever;
  private onProgress?: (progress: AgentTaskProgressPayload) => void;
  private taskId: string;
  private runId: string;
  private workspaceFiles: Map<string, string>;
  private validateTask?: () => Promise<TestResult>;
  private signal?: AbortSignal;

  constructor(options: OrchestratorOptions) {
    this.provider = options.provider;
    this.toolRegistry = options.toolRegistry;
    this.stateMachine = options.stateMachine;
    this.contextRetriever = options.contextRetriever;
    this.onProgress = options.onProgress;
    this.taskId = options.taskId;
    this.runId = options.runId;
    this.workspaceFiles = new Map(
      Array.from(options.workspaceFiles)
        .filter(([file]) => !isSensitiveWorkspacePath(file))
        .map(([file, content]) => [file, redactSecrets(content)])
    );
    this.validateTask = options.validateTask;
    this.signal = options.signal;
  }

  private sendProgress(
    state: AgentTaskProgressPayload['state'],
    stepName: string,
    message: string,
    percentage?: number
  ) {
    if (this.onProgress) {
      this.onProgress({
        taskId: this.taskId,
        runId: this.runId,
        state,
        stepName,
        message,
        percentage,
      });
    }
  }

  async executeTask(
    prompt: string,
    image?: { mimeType: string; data: string } | Array<{ mimeType: string; data: string }>
  ): Promise<string> {
    try {
      if (this.stateMachine.state === 'created') {
        await this.stateMachine.transition('planning');
      }

      this.sendProgress(
        'PLANNING',
        'Gather Context',
        'Retrieving relevant context from workspace',
        10
      );

      const safePrompt = redactSecrets(prompt);
      const contextChunks = this.contextRetriever.query(safePrompt, this.workspaceFiles);
      const contextString = contextChunks.map((c) => `File: ${c.file}\n${c.content}`).join('\n\n');

      let userImages: Array<{ mimeType: string; data: string }> | undefined;
      if (image) {
        userImages = Array.isArray(image) ? image : [image];
      }

      const messages: AIMessage[] = [
        {
          role: 'system',
          content: `You are an AI assistant. Here is some context:\n${contextString}`,
        },
        {
          role: 'user',
          content: safePrompt,
          images: userImages,
        },
      ];

      await this.stateMachine.transition('executing');

      const tools = this.toolRegistry.toAITools();

      this.sendProgress('EXECUTING', 'Model Query', 'Querying LLM with context and tools', 30);

      let loopCount = 0;
      let response: GenerateResponse | undefined;

      while (loopCount < MAX_STEPS) {
        loopCount++;
        this.signal?.throwIfAborted();

        response = await this.provider.generate({
          model: 'default',
          messages,
          tools,
          signal: this.signal,
        });
        this.signal?.throwIfAborted();

        messages.push(response.message);

        if (response.finishReason === 'tool_calls' && response.message.tool_calls) {
          for (const call of response.message.tool_calls) {
            this.sendProgress(
              'EXECUTING',
              'Execute Tool',
              `Executing tool ${call.function.name}`,
              50
            );

            let args;
            try {
              args = JSON.parse(call.function.arguments);
            } catch (e) {
              messages.push({
                role: 'tool',
                name: call.function.name,
                content: `Error: Invalid JSON arguments: ${e}`,
                tool_call_id: call.id,
              });
              continue;
            }

            const toolResult = await this.toolRegistry.executeTool(
              call.function.name,
              args,
              this.signal
            );
            noteWrittenFile(this.workspaceFiles, call.function.name, args, toolResult);

            this.sendProgress(
              'EXECUTING',
              'Tool Result',
              `Tool ${call.function.name} finished`,
              70
            );

            messages.push({
              role: 'tool',
              name: call.function.name,
              content: toolResult,
              tool_call_id: call.id,
            });
          }
        } else {
          break; // Done with generation
        }
      }

      const answer = finalAnswer(messages, response);
      await this.stateMachine.transition('validating');

      if (this.validateTask) {
        this.sendProgress('EXECUTING', 'Run Tests', 'Running automated tests', 80);
        const testResult = await this.validateTask();
        this.signal?.throwIfAborted();

        if (testResult.notRun) {
          this.sendProgress('EXECUTING', 'Tests not run', `Not tested: ${testResult.notRun}`, 95);
          await this.stateMachine.transition('awaiting_review');
          return withoutTests(answer.text, testResult.notRun);
        }
        if (!testResult.passed) {
          return await runRepairLoop(
            {
              stateMachine: this.stateMachine,
              contextRetriever: this.contextRetriever,
              provider: this.provider,
              toolRegistry: this.toolRegistry,
              workspaceFiles: this.workspaceFiles,
              validateTask: this.validateTask,
              signal: this.signal,
              onProgress: (state, step, msg, pct) => this.sendProgress(state, step, msg, pct),
            },
            testResult,
            messages
          );
        }
      }

      this.sendProgress(
        'SUCCESS',
        'Task Completed',
        answer.incomplete ?? 'Task executed successfully',
        100
      );

      await this.stateMachine.transition('awaiting_review');

      return redactSecrets(answer.text) || 'Task completed with tool execution.';
    } catch (error) {
      // The caller reports a cancellation, once it knows that everything has stopped.
      if (this.signal?.aborted) {
        await this.stateMachine.transition('cancelled');
        throw error;
      }
      // A failed repair has already said why. Failing twice would replace that reason.
      if (this.stateMachine.state === 'failed') throw error;
      await this.stateMachine.transition('failed');
      this.sendProgress(
        'FAILED',
        'Error',
        redactSecrets(error instanceof Error ? error.message : String(error)),
        100
      );
      throw error;
    }
  }

  async runTask(
    prompt: string,
    image?: { mimeType: string; data: string } | Array<{ mimeType: string; data: string }>
  ): Promise<string> {
    return this.executeTask(prompt, image);
  }
}
