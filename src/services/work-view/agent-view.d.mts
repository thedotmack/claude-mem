import type { Database } from 'bun:sqlite';

export function readEvidence(db: Database, kind: string, id: number): Record<string, unknown> | null;
