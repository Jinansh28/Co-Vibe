import { z } from 'zod';

export * from './envelope.js';
export * from './runtime.js';
export * from './limits.js';
export * from './operations.js';
export * from './projects.js';
export * from './workspaceId.js';
export * from './collaboration.js';

export const HealthCheckResponseSchema = z.object({
  service: z.string().min(1),
  status: z.enum(['ok', 'degraded', 'down']),
  timestamp: z.number().int().positive(),
  version: z.string().min(1),
  environment: z.string().optional(),
  commit: z.string().optional(),
  checks: z
    .object({
      configuration: z.enum(['ok', 'failed', 'not_checked']),
      database: z.enum(['ok', 'failed', 'unavailable', 'not_checked']),
    })
    .optional(),
});

export type HealthCheckResponse = z.infer<typeof HealthCheckResponseSchema>;
