// SPDX-License-Identifier: Apache-2.0

import { z } from 'zod';

/**
 * The one definition of an observer gaps query. GET /api/observer/gaps
 * validates its query string with it and `claude-mem observer gaps` validates
 * its arguments with it, so the CLI refuses exactly what the route answers 400
 * for and filters exactly as the route does.
 */
export const gapsQuerySchema = z.object({
  platformSource: z.string().min(1).max(64).optional(),
  project: z.string().min(1).max(512).optional(),
  sessionId: z.string().min(1).max(200).optional(),
  sinceEpochMs: z.coerce.number().int().min(0).optional(),
  fromPrompt: z.coerce.number().int().min(0).optional(),
  toPrompt: z.coerce.number().int().min(0).optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
}).strict();

export type GapsQuery = z.infer<typeof gapsQuerySchema>;
