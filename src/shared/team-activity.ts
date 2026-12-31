import { z } from 'zod';

export const activityTeamId = z.string().regex(/^[\w-]{1,128}$/);
export const managesTeam = (role: string) => role === 'owner' || role === 'admin';
const label = z.string().trim().min(1).max(256);
const instant = z.string().datetime({ offset: true }).nullable();
const folder = z.object({
  name: label, count: z.number().int().positive().safe(), lastDeliveryAt: instant,
}).strict();

export const activitySchema = z.object({
  teamId: activityTeamId,
  members: z.array(z.object({
    memberId: label, name: label,
    syncEnabled: z.boolean().nullable(), lastSyncAt: instant,
    sharing: z.boolean().nullable(), folders: z.array(folder),
  }).strict()),
}).strict().refine(({ members }) => new Set(members.map(m => m.memberId)).size === members.length);

export type TeamActivity = z.infer<typeof activitySchema> & { partial: boolean };
export type ActivityMember = TeamActivity['members'][number];
