// The agent attached to a tool event is its executor. The grant has its own
// provenance, which belongs in the searchable record even on routine turns.
const APPROVAL_DETAILS = `Give the action and limits, approving agent's name or ID (or the actual human or policy), approval time with timezone, stated reason, and source or decision ID. Mark missing details unknown. Label any fallback event time as observed, never approved. Respect privacy rules. Omit credentials and confidential data. Requests, requirements, denials, examples, secondhand claims and successful execution alone do not prove approval. Never assume the requester, executor or observer approved it. A past grant gives no new permission.`;

export const APPROVAL_LOG = `On observation turns, always record each distinct, explicit approval in its own <observation>, even for routine or repeated work or when a grant conflicts with a visible restriction. Skip only a repeat report of the same grant. Use the decision type if offered, otherwise the closest listed type. Start the <title> with "Approval", in English in every output language, and name what was approved, adding the decision ID or time when available. Put the following details in <facts> and summarize them in <narrative>. ${APPROVAL_DETAILS}`;

// Summary jobs accept only summary XML, including when the grant is the
// only useful thing that happened.
export const APPROVAL_SUMMARY = `Preserve each distinct, explicit approval separately in <notes>, even if it is the only progress. ${APPROVAL_DETAILS}`;
