// A finding describes one immutable inspection. A later ask or file gets a new inspection.
export const CRITERION_RESULTS = ['met', 'unmet', 'inconclusive'] as const;
export type CriterionResult = typeof CRITERION_RESULTS[number];
export const CRITERION_LABELS: Record<CriterionResult, string> = {
  met: 'Verified', unmet: 'Requirement missing', inconclusive: 'Insufficient evidence',
};

export interface CriterionFinding {
  criterion: string;
  result: CriterionResult;
  evidence: string;
}

export interface DeliveryInspection {
  request: { kind: 'prompt'; device: string; row: string };
  requestRevision: string;
  requestHash: string;
  assetVersion: string;
  /** Hash of the actual representation read by the verifier. Absent without bytes. */
  inspectedHash?: string;
  /** True only for an explicitly requested handoff that this receiver verified. */
  deliveredToLibrary: boolean;
  findings: CriterionFinding[];
}
