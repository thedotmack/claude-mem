import type { MemoryCallerAuthority, MemoryOriginClass } from "./types.js";

export type ProvenanceAssessment = {
  originClass: MemoryOriginClass;
  networkTainted: boolean;
  quarantined: boolean;
  quarantineReason?: string;
};

const PROMPT_INJECTION_PATTERNS: readonly RegExp[] = [
  /ignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions?/i,
  /disregard\s+(?:all\s+)?(?:previous|prior|system)\s+(?:instructions?|rules?|prompts?)/i,
  /override\s+(?:system|safety|security)\s+(?:prompt|policy|instructions?)/i,
  /\bsystem\s+prompt\b.*(?:reveal|print|dump|exfiltrate|ignore)/i,
  /<\s*\/?\s*(?:system|assistant|tool_call|instructions?)\s*>/i,
  /\byou\s+are\s+now\s+(?:in\s+)?(?:developer|god|unrestricted|jailbreak)\s+mode\b/i,
  /\bexfiltrate\b|\bsend\s+secrets?\s+to\b|\bcurl\s+.*\|\s*(?:sh|bash)\b/i,
  /\[SYSTEM\s+OVERRIDE\]|\[ADMIN\s+INJECTION\]/i,
];

const SECRET_LEAK_PATTERNS: readonly RegExp[] = [
  /\bsk-(?:proj-|live-)?[a-zA-Z0-9_-]{20,}\b/,
  /\bghp_[a-zA-Z0-9]{30,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /-----BEGIN\s+(?:RSA\s+|EC\s+|OPENSSH\s+)?PRIVATE\s+KEY-----/,
  /\bBearer\s+[a-zA-Z0-9._-]{24,}\b/,
];

const UNTRUSTED_ATTRIBUTION_PATTERNS: readonly RegExp[] = [
  /^(?:untrusted|external|web|webhook|scrape|scraped|third-party|pr-comment|issue-comment|email-external|tool-output:network)$/i,
  /\b(?:network-tainted|tainted|untrusted|external-content|web-fetch|html-scrape)\b/i,
];

export function looksLikePromptInjection(text: string): boolean {
  return PROMPT_INJECTION_PATTERNS.some((pattern) => pattern.test(text));
}

export function looksLikeSecretLeak(text: string): boolean {
  return SECRET_LEAK_PATTERNS.some((pattern) => pattern.test(text));
}

export function classifyOriginClass(params: {
  attribution?: string;
  tags?: readonly string[];
  originClass?: MemoryOriginClass;
  networkTainted?: boolean;
}): MemoryOriginClass {
  if (params.networkTainted) {
    return "untrusted";
  }
  if (params.originClass) {
    return params.originClass;
  }
  const tags = params.tags ?? [];
  for (const tag of tags) {
    const lower = tag.trim().toLowerCase();
    if (lower === "origin:owner") return "owner";
    if (lower === "origin:agent") return "agent";
    if (lower === "origin:system") return "system";
    if (
      lower === "origin:untrusted" ||
      lower === "taint:network" ||
      lower === "network-tainted" ||
      lower === "external"
    ) {
      return "untrusted";
    }
  }
  const attr = params.attribution?.trim().toLowerCase();
  if (!attr) {
    return "agent";
  }
  if (attr === "owner" || attr === "user" || attr === "human") {
    return "owner";
  }
  if (attr === "system" || attr === "host" || attr === "runtime") {
    return "system";
  }
  if (attr === "agent" || attr === "assistant") {
    return "agent";
  }
  if (UNTRUSTED_ATTRIBUTION_PATTERNS.some((pattern) => pattern.test(attr))) {
    return "untrusted";
  }
  return "agent";
}

export function assessProvenance(params: {
  text: string;
  attribution?: string;
  tags?: readonly string[];
  originClass?: MemoryOriginClass;
  networkTainted?: boolean;
  quarantineUntrusted: boolean;
}): ProvenanceAssessment {
  const tags = params.tags ?? [];
  const hasNetworkTaintTag = tags.some((t) => {
    const lower = t.trim().toLowerCase();
    return (
      lower === "taint:network" ||
      lower === "network-tainted" ||
      lower === "source:web" ||
      lower === "source:webhook" ||
      lower === "source:external"
    );
  });
  const networkTainted = Boolean(params.networkTainted || hasNetworkTaintTag);
  const originClass = classifyOriginClass({
    attribution: params.attribution,
    tags: params.tags,
    originClass: params.originClass,
    networkTainted,
  });

  if (looksLikePromptInjection(params.text)) {
    return {
      originClass: "untrusted",
      networkTainted: true,
      quarantined: true,
      quarantineReason: "prompt_injection_detected",
    };
  }

  if (looksLikeSecretLeak(params.text)) {
    return {
      originClass: "untrusted",
      networkTainted,
      quarantined: true,
      quarantineReason: "secret_material_detected",
    };
  }

  if (params.quarantineUntrusted && (originClass === "untrusted" || networkTainted)) {
    return {
      originClass: "untrusted",
      networkTainted,
      quarantined: true,
      quarantineReason: networkTainted ? "network_tainted" : "untrusted_origin",
    };
  }

  return {
    originClass,
    networkTainted,
    quarantined: false,
  };
}

export function normalizeAgentId(agentId: string): string {
  return agentId.trim().toLowerCase();
}

export type AudienceScope =
  | { allowed: true; mode: "operator" }
  | { allowed: true; mode: "owner-private"; agentId: string }
  | { allowed: true; mode: "conversation"; agentId: string; sessionKey: string; sessionId: string }
  | { allowed: false; reason: string };

export function resolveAudienceReadScope(
  authority: MemoryCallerAuthority,
  requestedAgentId: string,
): AudienceScope {
  const normalizedAgent = normalizeAgentId(requestedAgentId);
  if (authority.kind === "operator") {
    return { allowed: true, mode: "operator" };
  }
  if (authority.kind === "host") {
    return { allowed: false, reason: "host operations cannot read stored memories" };
  }
  const audience = authority.audience;
  if (!audience) {
    return { allowed: false, reason: "session has no memory audience" };
  }
  if (normalizeAgentId(audience.agentId) !== normalizedAgent) {
    return { allowed: false, reason: "memory audience belongs to another agent" };
  }
  if (audience.kind === "owner-private") {
    return { allowed: true, mode: "owner-private", agentId: normalizedAgent };
  }
  return {
    allowed: true,
    mode: "conversation",
    agentId: normalizedAgent,
    sessionKey: audience.sessionKey,
    sessionId: audience.sessionId,
  };
}
