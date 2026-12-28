import { z } from 'zod';
import { ToolDefinition } from './registry.js';
import * as fs from 'fs/promises';
import { dirname } from 'node:path';
import {
  assertModelWorkspacePath,
  isSensitiveWorkspacePath,
  redactSecrets,
} from '@co-vibe/security';

function getWorkspaceRoot() {
  return process.env.WORKSPACE_ROOT || process.cwd();
}

export function createFilesystemTools(workspaceRoot?: string) {
  const resolveRoot = () => workspaceRoot || getWorkspaceRoot();

  const readFile: ToolDefinition = {
    name: 'read_file',
    description: 'Reads the contents of a file.',
    schema: z.object({
      path: z.string().describe('The path to the file to read'),
    }),
    timeoutMs: 5000,
    execute: async ({ path }) => {
      const safePath = assertModelWorkspacePath(resolveRoot(), path);
      const content = await fs.readFile(safePath, 'utf8');
      return redactSecrets(content);
    },
  };

  const writeFile: ToolDefinition = {
    name: 'write_file',
    description: 'Writes content to a file. Missing folders are created.',
    schema: z.object({
      path: z.string().describe('The path to the file to write'),
      content: z.string().describe('The content to write to the file'),
    }),
    timeoutMs: 10000,
    execute: async ({ path, content }) => {
      const safePath = assertModelWorkspacePath(resolveRoot(), path);
      if (redactSecrets(content) !== content) throw new Error('PROTECTED_WORKSPACE_CONTENT');
      // No other tool can create a folder in the project.
      await fs.mkdir(dirname(safePath), { recursive: true });
      await fs.writeFile(safePath, content, 'utf8');
      return `Successfully wrote to ${path}`;
    },
  };

  const listDir: ToolDefinition = {
    name: 'list_dir',
    description: 'Lists the contents of a directory.',
    schema: z.object({
      path: z.string().describe('The path to the directory to list'),
    }),
    timeoutMs: 5000,
    execute: async ({ path }) => {
      const safePath = assertModelWorkspacePath(resolveRoot(), path);
      const files = await fs.readdir(safePath);
      return files.filter((file) => !isSensitiveWorkspacePath(file)).join('\n');
    },
  };

  return { readFileTool: readFile, writeFileTool: writeFile, listDirTool: listDir };
}

const defaultTools = createFilesystemTools();
export const readFileTool = defaultTools.readFileTool;
export const writeFileTool = defaultTools.writeFileTool;
export const listDirTool = defaultTools.listDirTool;
