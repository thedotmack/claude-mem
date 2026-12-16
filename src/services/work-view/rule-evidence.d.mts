export function evidenceCandidateDirectories(ledgerDir: string): string[];
export function evidenceSignature(ledgerDir: string): string;
export function attachRuleEvidence(rules: unknown[], records: { sessions: unknown[]; prompts: unknown[] }, excludedPromptIds?: Set<number>, ledgerDir?: string | null, unfilteredPrompts?: unknown[]): void;
