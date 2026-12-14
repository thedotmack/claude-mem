// A finding describes one immutable inspection. A later ask or file gets a new inspection.
export const CRITERION_RESULTS = ['met', 'unmet', 'inconclusive'] as const;
export type CriterionResult = typeof CRITERION_RESULTS[number];
export const CRITERION_LABELS: Record<CriterionResult, string> = {
  met: 'Verified', unmet: 'Requirement missing', inconclusive: 'Insufficient evidence',
};

/** Receiver findings about one file version. Never include the prompt or its proof. */
export const REQUEST_BINDING_REASONS = {
  missing: 'The capture record has no verified link to a user request, so the requirements check was skipped for this file version.',
  changed: 'The user request changed after capture, so its current requirements cannot be verified for this file version.',
  unavailable: 'The shared record contains no request verification result for this file version.',
} as const;
export type RequestBindingReason = typeof REQUEST_BINDING_REASONS[keyof typeof REQUEST_BINDING_REASONS];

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
