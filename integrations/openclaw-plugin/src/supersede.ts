export type ExtractedSlot = {
  slotKey: string;
  topic: string;
  subject: string;
};

const TOPIC_KEYWORDS: ReadonlyArray<readonly [string, RegExp]> = [
  ["database", /\b(database|datastore|postgres(?:ql)?|mysql|sqlite|cockroachdb|dynamodb|mongodb|mariadb|relational storage|primary db)\b/i],
  ["hosting", /\b(hosting|cloud provider|deployed? (?:to|on)|deploy(?:ment)? target|kubernetes|aws|gcp|azure|fly\.io|vercel|cloudflare|ecs|eks|render)\b/i],
  ["auth", /\b(auth(?:entication)?|oauth|oidc|jwt|session cookie|clerk|auth0|supabase auth|passkey|sso|saml)\b/i],
  ["queue", /\b(queue|message broker|kafka|rabbitmq|sqs|nats|bullmq|redis streams|celery|temporal)\b/i],
  ["cache", /\b(cache|caching|redis|memcached|valkey|dragonfly)\b/i],
  ["language", /\b(programming language|written in|runtime|typescript|python|rust|go|golang|java|node\.?js|bun|deno)\b/i],
  ["testing", /\b(test(?:ing)? framework|vitest|jest|pytest|playwright|mocha|cypress|unit tests?)\b/i],
  ["monitoring", /\b(monitoring|observability|telemetry|datadog|prometheus|grafana|sentry|otel|opentelemetry)\b/i],
  ["rate_limit", /\b(rate limit(?:ing)?|throttl(?:e|ing)|requests? per (?:second|minute)|rpm|rps|quota)\b/i],
  ["release", /\b(release (?:day|schedule|cadence)|deploy(?:ment)? (?:day|window)|ships? on|shipping cadence)\b/i],
  ["style", /\b(response style|reply style|concise|bullet points?|verbose|prose|markdown tables?|tone|formatting preference|prefer(?:s)? (?:short|brief|detailed|bullet|plain))\b/i],
  ["ownership", /\b(owner|maintainer|tech lead|on-?call|dri|responsible for)\b/i],
  ["model", /\b(llm|embedding model|inference model|claude|gpt|gemini|llama|qwen|mistral|vector model)\b/i],
  ["ci", /\b(ci\/cd|github actions|buildkite|circleci|gitlab ci|pipeline)\b/i],
];

const HISTORICAL_QUERY_RE =
  /\b(before|previously|formerly|originally|earlier|used to|prior to|history|timeline|when did|switched from|migrated from|replaced|deprecated|old(?:er)?|in (?:january|february|march|april|may|june|july|august|september|october|november|december)|last (?:month|quarter|year))\b/i;

export function isHistoricalQuery(query: string): boolean {
  return HISTORICAL_QUERY_RE.test(query);
}

export function detectTopic(text: string): string | null {
  for (const [topic, pattern] of TOPIC_KEYWORDS) {
    if (pattern.test(text)) {
      return topic;
    }
  }
  return null;
}

export function extractSlot(params: {
  text: string;
  title?: string;
  subject?: string;
  kind?: string;
  projectKey?: string | null;
}): ExtractedSlot | null {
  const combined = [params.title, params.subject, params.text].filter(Boolean).join(" ");
  const topic = detectTopic(combined);
  if (!topic) {
    if (params.subject && params.kind) {
      const normalizedSubject = params.subject.trim().toLowerCase().replace(/[^a-z0-9/_-]+/g, "-");
      const scope = params.projectKey ?? "global";
      return {
        slotKey: `${scope}::${params.kind.toLowerCase()}::${normalizedSubject}`,
        topic: params.kind.toLowerCase(),
        subject: normalizedSubject,
      };
    }
    return null;
  }

  const normalizedSubject = params.subject
    ? params.subject.trim().toLowerCase().replace(/[^a-z0-9/_-]+/g, "-")
    : topic === "style"
      ? "user-preference"
      : "default";

  const scope = topic === "style" ? "global" : (params.projectKey ?? "global");
  return {
    slotKey: `${scope}::${topic}::${normalizedSubject}`,
    topic,
    subject: normalizedSubject,
  };
}
