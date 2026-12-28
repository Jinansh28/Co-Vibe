import { describe, it, expect } from 'vitest';
import { ContextRetriever } from '../src/retrieval.js';

describe('ContextRetriever', () => {
  it('retrieves files based on symbol query and fits within budget', () => {
    const retriever = new ContextRetriever(100); // Small budget of 100 tokens ~ 400 chars
    const fileContents = new Map<string, string>();

    fileContents.set(
      'apps/api/src/middleware/auth.ts',
      `
      export class AuthMiddleware {
        handle() {}
      }
    `
    );

    fileContents.set(
      'apps/api/src/other.ts',
      `
      export class OtherClass {
        // Lots of content to test budget
        // ...
        // ...
      }
    `.repeat(10)
    );

    const results = retriever.query('AuthMiddleware', fileContents);

    expect(results.length).toBeGreaterThan(0);
    expect(results[0].file).toBe('apps/api/src/middleware/auth.ts');

    // Check budget constraint
    const totalChars = results.reduce((acc, chunk) => acc + chunk.content.length, 0);
    expect(totalChars).toBeLessThanOrEqual(400); // 100 tokens * 4 chars
  });

  it('ranks stack trace files higher', () => {
    const retriever = new ContextRetriever();
    const fileContents = new Map<string, string>();

    fileContents.set(
      '/src/errorFile.ts',
      `
      export function throwError() {
        throw new Error('Test');
      }
    `
    );

    fileContents.set(
      '/src/other.ts',
      `
      export function somethingElse() {
        console.log('hi');
      }
    `
    );

    const stackTrace = `
      Error: Test
        at throwError (/src/errorFile.ts:3:15)
        at main (/src/main.ts:10:5)
    `;

    // Both files get processed, but errorFile.ts should have high relevance due to stack trace
    const results = retriever.query('throwError', fileContents, stackTrace);

    expect(results.length).toBeGreaterThan(0);
    expect(results[0].file).toBe('/src/errorFile.ts');
    expect(results[0].relevance).toBeGreaterThanOrEqual(10);
  });

  it('AI-02: constructs deterministic lexical + AST + stack trace context within 500ms under 40% token budget', () => {
    const retriever = new ContextRetriever(); // Default 40% budget of 8000 tokens = 3200 tokens (12800 chars)
    const fileContents = new Map<string, string>();

    for (let i = 0; i < 30; i++) {
      fileContents.set(
        `src/module-${i}.ts`,
        `export function helper${i}(x: number): number {\n  return x + ${i};\n}\nexport interface Config${i} { enabled: boolean; }\n` +
          `// padding comment line\n`.repeat(15)
      );
    }
    fileContents.set(
      'src/math.ts',
      `export function computeTotal(a: number, b: number): number {\n  return a + b;\n}\n`
    );

    const stackTrace = `Error: Unexpected NaN\n    at computeTotal (src/math.ts:2:10)\n`;
    const startedAt = performance.now();
    const firstRun = retriever.query('computeTotal helper1', fileContents, stackTrace);
    const elapsedMs = performance.now() - startedAt;
    const secondRun = retriever.query('computeTotal helper1', fileContents, stackTrace);

    console.info(`[Context AI-02] elapsedMs=${elapsedMs.toFixed(2)} chunks=${firstRun.length}`);

    expect(elapsedMs).toBeLessThan(500);
    expect(firstRun).toEqual(secondRun);
    expect(firstRun.length).toBeGreaterThan(0);
    expect(firstRun[0].file).toBe('src/math.ts');

    const totalChars = firstRun.reduce((acc, chunk) => acc + chunk.content.length, 0);
    expect(totalChars).toBeLessThanOrEqual(3200 * 4);
  });
});

describe('ContextRetriever with changing files', () => {
  it('uses the current content, and parses only code (BUG-084)', () => {
    const retriever = new ContextRetriever();
    const files = new Map([
      ['a.ts', 'export function oldName() {}'],
      ['notes.md', 'export function newName() {}'],
    ]);
    expect(retriever.query('fix oldName', files).map(({ file }) => file)).toEqual(['a.ts']);
    files.set('a.ts', 'export function newName() {}');
    expect(retriever.query('fix oldName', files)).toEqual([]);
    expect(retriever.query('fix newName', files).map(({ file }) => file)).toEqual(['a.ts']);
  });
});
