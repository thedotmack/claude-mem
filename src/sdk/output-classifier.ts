/**
 * Output-fidelity classifier for observer/summarizer SDK responses (plan-11, #2485).
 *
 * The observer SDK is supposed to emit `<observation>`/`<summary>` XML, but it
 * sometimes returns conversational prose or an empty/idle string instead.
 * Historically parseAgentXml just returned `{ valid: false }` and the whole
 * batch was dropped silently, leaving observations stuck at zero with no
 * signal. This classifier splits the non-XML cases apart so the pipeline can
 * log a visible preview while dropping benign skip/no-op output.
 */

export type ObserverOutputClass = 'xml' | 'idle' | 'prose';

const PREVIEW_LENGTH = 200;

/**
 * Returns a short, single-line preview of raw output for diagnostics/logging so
 * a dropped batch is visible instead of silent.
 */
export function previewOutput(raw: unknown, maxLength: number = PREVIEW_LENGTH): string {
  if (typeof raw !== 'string') {
    return `(non-string output: ${typeof raw})`;
  }
  const collapsed = raw.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= maxLength) {
    return collapsed;
  }
  return `${collapsed.slice(0, maxLength)}…(+${collapsed.length - maxLength} chars)`;
}

const KNOWN_BLOCK_KINDS = new Set([
  'text', 'thinking', 'redacted_thinking', 'tool_use', 'tool_result',
  'image', 'document', 'server_tool_use', 'web_search_tool_result',
]);

export type ObserverOutputShape =
  | 'text'
  | 'blank-text'
  | 'non-text-blocks-only'
  | 'no-content-blocks'
  | 'unrecognized-content';

export interface ObserverOutputShapeReport {
  shape: ObserverOutputShape;
  /** Whitelisted block kinds, deduped and sorted. Never carries block content. */
  blockKinds: string[];
}

export function describeObserverOutputShape(content: unknown): ObserverOutputShapeReport {
  if (content == null) {
    return { shape: 'no-content-blocks', blockKinds: [] };
  }

  if (typeof content === 'string') {
    return {
      shape: content.trim() !== '' ? 'text' : 'blank-text',
      blockKinds: [],
    };
  }

  if (Array.isArray(content)) {
    if (content.length === 0) {
      return { shape: 'no-content-blocks', blockKinds: [] };
    }

    const kindsSet = new Set<string>();
    let hasTextBlock = false;
    let joined = '';

    for (const element of content) {
      let kind = 'other';
      try {
        const t = element != null ? (element as any).type : undefined;
        if (typeof t === 'string' && KNOWN_BLOCK_KINDS.has(t)) {
          kind = t;
        }
      } catch {
        kind = 'other';
      }
      kindsSet.add(kind);
      if (kind === 'text') {
        hasTextBlock = true;
        try {
          const txt = (element as any).text;
          if (typeof txt === 'string') {
            joined += (joined ? '\n' : '') + txt;
          }
        } catch { /* skip elements with throwing text getter */ }
      }
    }

    const blockKinds = [...kindsSet].sort();

    if (!hasTextBlock) {
      return { shape: 'non-text-blocks-only', blockKinds };
    }

    return {
      shape: joined.trim() !== '' ? 'text' : 'blank-text',
      blockKinds,
    };
  }

  return { shape: 'unrecognized-content', blockKinds: [] };
}

export function formatEmptyOutputReason(report: ObserverOutputShapeReport): string | undefined {
  if (report.shape === 'text') {
    return undefined;
  }
  if (report.shape === 'non-text-blocks-only') {
    return `non-text-blocks-only(${report.blockKinds.join(',')})`;
  }
  return report.shape;
}

/**
 * Classify an observer/summarizer SDK output.
 *
 * - `xml`      — contains a parseable `<observation>`/`<summary>`/`<skip_summary/>`
 *                root tag. (Whether it ultimately yields rows is parseAgentXml's
 *                job; this is the structural gate.)
 * - `idle`     — empty / whitespace-only. Benign: the SDK had nothing to say.
 * - `prose`    — any other non-XML text. Conversational output; not persisted.
 */
export function classifyObserverOutput(raw: unknown): ObserverOutputClass {
  if (typeof raw !== 'string' || raw.trim() === '') {
    return 'idle';
  }

  if (/<(observation|summary)\b/i.test(raw) || /<skip_summary\b/i.test(raw)) {
    return 'xml';
  }

  return 'prose';
}

/**
 * Detect provider quota prose returned as an assistant message instead of a
 * structured SDK/system error. Quota pauses preserve claimed work; ordinary
 * observer prose is confirmed and dropped.
 */
export function isQuotaLimitedObserverOutput(raw: unknown): boolean {
  if (typeof raw !== 'string' || raw.trim() === '') {
    return false;
  }

  if (/<(observation|summary)\b/i.test(raw) || /<skip_summary\b/i.test(raw)) {
    return false;
  }

  const text = raw.toLowerCase().replace(/\s+/g, ' ').trim();

  return (
    // Wordings Claude Code actually writes when a subscription window or the
    // credit balance is exhausted:
    //   "You've hit your session limit · resets 5:50pm (America/Los_Angeles)"
    //   "You've reached your Fable 5 limit. Run /usage-credits to continue…"
    //   "You're out of usage credits. Run /usage-credits to keep using…"
    /\byou'?ve (?:hit|reached) your\b.{0,40}\blimit\b/.test(text) ||
    // The Anthropic API billing notice, returned as the whole assistant
    // response when an API key's credit balance is exhausted (#4632):
    //   "Credit balance is too low"
    //   "Your credit balance is too low to access the Anthropic API. …"
    // Anchored at the start because the notice IS the response; prose that
    // merely narrates a low balance mid-sentence stays unmatched. The CLI can
    // also wrap it in its 400 envelope:
    //   'API Error: 400 {"error":{…,"message":"Your credit balance is too low…"}}'
    /^(?:your )?credit balance is too low\b/.test(text) ||
    /^api error: 400\b.*\bcredit balance is too low\b/.test(text) ||
    // Anchored for the same reason: "The application session limit is
    // configurable." is a normal reply, and a match pauses capture.
    /^session limit reached\b/.test(text) ||
    /^you'?re out of (?:usage )?credits\b/.test(text) ||
    /\/usage-credits\b/.test(text) ||
    /\bclaude\b.*\busage\b.*\blimit\b.*\b(reached|exceeded|exhausted|reset|resets|try again)\b/.test(text) ||
    /\b(reached|exceeded|exhausted)\b.*\bclaude\b.*\busage\b.*\blimit\b/.test(text) ||
    /\bweekly\b.*\b(limit|quota)\b.*\b(reached|exceeded|exhausted|reset|resets|try again)\b/.test(text) ||
    /\b(reached|exceeded|exhausted)\b.*\bweekly\b.*\b(limit|quota)\b/.test(text) ||
    /\bsubscription\b.*\b(limit|quota)\b.*\b(reached|exceeded|exhausted|reset|resets|try again)\b/.test(text) ||
    /\b(rate limit|quota)\b.*\b(subscription|weekly|claude usage)\b.*\b(reached|exceeded|exhausted|reset|resets|try again)\b/.test(text)
  );
}

/**
 * Detect a provider rate limit (HTTP 429) that Claude Code returned as the
 * assistant reply instead of throwing (#5428):
 *   "API Error: Request rejected (429) · The request was rate limited. Its
 *    source could not be identified. Retry after the indicated delay."
 *   "API Error: 429 Too Many Requests"
 *   'API Error: 429 {"type":"error","error":{"type":"rate_limit_error",…}}'
 *
 * A throttle is not a spent allowance, so it is kept apart from
 * isQuotaLimitedObserverOutput: callers pause on the short rate-limit window
 * instead of the quota one, exactly as a thrown 429 already does.
 *
 * Anchored at the start, like the other CLI envelopes: the 429 must be the
 * status the "API Error" envelope reports. Without the envelope, only the
 * gateway's complete refusal counts, anchored at both ends, so a reply that
 * merely uses its words ("The request was rate limited. Logged nothing new.")
 * is not one. "You have 429 files to review" and "The request was rate limited
 * during testing; nothing new to record" are ordinary prose and stay unmatched, because a false match pauses the
 * generator and requeues a batch the observer has already answered.
 */
export function isRateLimitedObserverOutput(raw: unknown): boolean {
  if (typeof raw !== 'string' || raw.trim() === '') {
    return false;
  }

  if (/<(observation|summary)\b/i.test(raw) || /<skip_summary\b/i.test(raw)) {
    return false;
  }

  const text = raw.toLowerCase().replace(/\s+/g, ' ').trim();

  return (
    /^api error:?\s*(?:request rejected\s*)?\(?429\)?(?=$|[\s·:{.,])/.test(text) ||
    /^the request was rate limited\. its source could not be identified\. retry after the indicated delay\.?$/.test(text)
  );
}

/**
 * Detect context-window-overflow prose returned as an assistant message.
 *
 * The observer holds one long-lived conversation per session and appends every
 * observation to it, so a busy session eventually pushes that conversation past
 * the model's context ceiling. The provider then answers "Prompt is too long"
 * as ordinary assistant text rather than as a structured error. Without this
 * check that text classifies as `prose`, the batch is confirmed and dropped,
 * the next observation appends yet more, and the session re-sends an
 * over-ceiling prompt on every tool call for the rest of its life — the
 * unbounded-cost path behind #3800 (2,264 rejections in one day).
 *
 * Overflow is recoverable, unlike quota or auth: recycling the conversation
 * fixes it, because a single observation prompt is field-truncated well under
 * any ceiling.
 */
export function isContextOverflowObserverOutput(raw: unknown): boolean {
  if (typeof raw !== 'string' || raw.trim() === '') {
    return false;
  }

  if (/<(observation|summary)\b/i.test(raw) || /<skip_summary\b/i.test(raw)) {
    return false;
  }

  const text = raw.toLowerCase().replace(/\s+/g, ' ').trim();

  return (
    /\b(?:prompt|input|conversation|request) is too long\b/.test(text) ||
    /\bmaximum context length\b/.test(text) ||
    /\bcontext (?:window|length|limit)\b.{0,30}\b(?:exceeded|too (?:long|large)|overflow)\b/.test(text) ||
    /\bexceeds?\b.{0,30}\bcontext (?:window|length|limit)\b/.test(text) ||
    /\b(?:too many|exceeds the maximum number of) (?:input )?tokens\b/.test(text) ||
    /\breduce the length of the messages\b/.test(text)
  );
}

/**
 * Detect the org-policy refusal Claude Code returns as the whole response when
 * the account's organization has disabled subscription access (#4677):
 *   "Your organization has disabled Claude subscription access for Claude
 *    Code · Use an Anthropic API key instead, or ask your admin to enable
 *    access"
 *
 * Anchored at BOTH ends, like the signed-out wording: the notice alone, or the
 * notice plus the CLI's own remediation, and nothing else. An observation that
 * opens with the same words and runs on ("…, so we updated the setup guide")
 * stays unmatched, because a false match here pauses the generator for an auth
 * repair nobody needs.
 *
 * It is an auth failure (the credential is refused), but /login cannot fix it,
 * so callers book it with its own remedy.
 */
export function isOrgDisabledSubscriptionObserverOutput(raw: unknown): boolean {
  if (typeof raw !== 'string' || raw.trim() === '') {
    return false;
  }

  const text = raw.toLowerCase().replace(/\s+/g, ' ').trim();

  return /^your organization has disabled claude (?:[a-z]+ )?subscription access for claude code\s*(?:[.!]|[·|:\-–—]\s*use an anthropic api key instead,? or ask your admin to enable access\s*[.!]?)?\s*$/.test(text);
}

/**
 * Detect Claude Code's Anthropic verification-hold response. It is an account
 * refusal rather than observer prose: requeue the claimed work and tell the
 * owner to complete verification. Keep the complete CLI envelope anchored so
 * an observation that discusses the portal is not mistaken for a refusal.
 */
export function isAnthropicVerificationHoldObserverOutput(raw: unknown): boolean {
  if (typeof raw !== 'string' || raw.trim() === '') return false;
  if (/<(observation|summary)\b/i.test(raw) || /<skip_summary\b/i.test(raw)) return false;

  const text = raw.toLowerCase().replace(/\s+/g, ' ').trim();
  return /^api error:\s*your account can(?:not|'t|’t) receive replies from claude right now[.!]?\s+you can find the next step in the anthropic verification portal:\s*https:\/\/portal\.anthropic\.com\/verify\?org=[^\s]+[.!]?$/.test(text);
}

/**
 * A credential refusal where the CLI writes one: it opens the response, or
 * follows the "·" that joins the CLI's own notices ("Please run /login · API
 * Error: 401"). Anywhere else the words belong to a reply about the observed
 * work ("Nothing to record; the test returned HTTP 401 as expected").
 */
const AUTH_REFUSAL_REPORT = new RegExp(
  String.raw`(?:^|[·|]\s*)(?:(?:claude code returned an error result|error):\s*)*(?:` + [
    String.raw`failed to authenticate`,
    String.raw`authentication (?:failed|failure|error)`,
    String.raw`(?:api|http)\s*(?:error\s*)?:?\s*(?:401|403)`,
    String.raw`(?:401|403)\s+(?:unauthorized|forbidden)`,
    String.raw`status\s*[:=]?\s*(?:401|403)`,
    String.raw`request failed with\s+(?:401|403)`,
  ].join('|') + String.raw`)\b`,
);

/**
 * Detect provider authentication-failure prose so claimed work can be retried
 * after the user restores provider authentication.
 */
export function isAuthFailureObserverOutput(raw: unknown): boolean {
  if (typeof raw !== 'string' || raw.trim() === '') {
    return false;
  }

  if (/<(observation|summary)\b/i.test(raw) || /<skip_summary\b/i.test(raw)) {
    return false;
  }

  const text = raw.toLowerCase().replace(/\s+/g, ' ').trim();

  return (
    // The CLI's own signed-out wording, which says nothing about
    // "authentication" and so matched none of the patterns below.
    //
    // Anchored at BOTH ends, because every looser shape I tried let prose
    // through: a completed observation can open with the same words ("Not
    // logged in during the reboot window; …"), and it can follow them with a
    // separator too ("Not logged in — the observer recorded nothing new"). A
    // leading anchor answers the first and not the second; only requiring the
    // status to be the WHOLE response answers both. Misclassifying prose here
    // resets a batch that already succeeded and pauses the generator, so the
    // rule has to close, not narrow.
    //
    // Two shapes, and the CLI emits no third: the status alone, or the status
    // plus its own /login remediation.
    /^not logged in\b\s*[.!]?\s*$/.test(text) ||
    /^not logged in\b\s*[·|:\-–—]\s*(?:please\s+)?run\s+\/login\b\s*[.!]?\s*$/.test(text) ||
    // The org-policy refusal (#4677); see isOrgDisabledSubscriptionObserverOutput.
    isOrgDisabledSubscriptionObserverOutput(raw) ||
    // The remediation half of the same line: "<state> · Please run /login".
    // Required to END the response, so it is the CLI telling the user what to
    // do rather than an observation quoting the instruction — the existing
    // false cases ("Please run /login in the observed project instructions")
    // run on into a sentence and stay unmatched.
    /(?:^|[·|]\s*)please run \/login\b\s*[.!]?\s*$/.test(text) ||
    AUTH_REFUSAL_REPORT.test(text) ||
    /\b(?:authentication|auth)\b.{0,20}\b(?:required|expired|invalid|again)\b.{0,20}\/login\b/.test(text) ||
    /\/login\b.{0,40}\b(?:to\s+authenticate|again|to\s+continue|and\s+retry|reauthenticate|credentials|provider|claude)\b/.test(text)
  );
}

/**
 * Detect the spawned CLI's own transport/API failure returned as the response
 * body.
 *
 * When the child cannot reach the provider it does not crash — it prints its
 * error and exits 0, so the text arrives here looking like any other non-XML
 * output. Without a class of its own it falls to the generic prose branch,
 * which confirms (drops) the claimed batch: a transient network fault becomes
 * permanent data loss (#3752).
 *
 * Kept deliberately tight. A false positive requeues work and pauses the
 * generator, so the patterns anchor on the shapes the CLI actually emits —
 * the error as the whole response — rather than on any mention of a network
 * word, which an observer narrating a connectivity bug would trip.
 */
/**
 * Conditions that make a failure a *transport* failure — the request never got
 * an answer — as opposed to one the server understood and refused. Only the
 * former is worth requeuing: a refusal fails identically on every retry, so
 * treating it as transport turns one bad batch into an endless one.
 */
const NETWORK_CONDITION =
  /\b(?:connect|connection|network|socket|dns|proxy|tls|ssl|certificate|unreachable|econnrefused|econnreset|etimedout|enotfound|enetunreach|ehostunreach|epipe|econnaborted|eai_again|eproto)\b|\bfetch failed\b|\bsocket hang up\b/;

/**
 * A response stream cut off part-way. The CLI reports these behind an
 * envelope — "API Error: Connection closed mid-response. The response above
 * may be incomplete.", "API Error: premature close", "Error: stream ended
 * unexpectedly" — and each phrase names the failure outright. So it counts as
 * a network condition (the api/http/request and bare-error envelopes need one)
 * AND as a concrete failure, which keeps the CLI's own "may be incomplete"
 * clause from getting the whole report rejected as prose (#3460).
 */
const STREAM_CUT = /\bclosed mid-response\b|\bpremature close\b|\bended unexpectedly\b/;

/**
 * An `<envelope> error` prefix only counts when the response is *reporting* the
 * error rather than talking about one. A report either stops at the envelope or
 * introduces its detail with punctuation; prose runs straight on into a
 * sentence ("Connection error handling was reviewed"). Punctuation is a
 * necessary condition, not a sufficient one — see
 * selfDescribingEnvelopeReportsAFailure for the half it does not carry.
 *
 * A trailing full stop is deliberately NOT a delimiter here. "Network error."
 * therefore goes undetected, which is the safe direction: a miss leaves today's
 * behaviour in place, while a false positive requeues the batch and pauses the
 * generator — a retry loop over work that already completed.
 */
const ENVELOPE_IS_A_REPORT = {
  fetchNetworkConnection: /^(?:fetch|network|connection)\s*error\b\s*(?::|-|–|—|$)\s*/,
  apiHttpRequest: /^(?:api|http|request)\s*error\b\s*(?::|-|–|—|$)\s*/,
  bareError: /^error\s*:\s*/,
};

/**
 * A verb of being is what separates a sentence *about* an error from the error
 * itself. What a CLI puts after its envelope is a fragment naming a condition —
 * "upstream closed", "peer reset the stream", "ECONNRESET". What an observer
 * puts there predicates about one — "recovery is already covered by the retry
 * wrapper".
 */
const DETAIL_IS_A_CLAUSE = /\b(?:is|are|was|were|be|been|being|has|have|had)\b/;

/**
 * The words that only a failure uses. Deliberately narrower than
 * NETWORK_CONDITION, whose generic nouns — connect, connection, network,
 * socket, proxy — are exactly what prose about networking code is full of, so
 * they cannot re-admit a clause this detector has already judged to be prose.
 */
const CONCRETE_FAILURE =
  /\b(?:econnrefused|econnreset|etimedout|enotfound|enetunreach|ehostunreach|epipe|econnaborted|eai_again|eproto|unreachable|refused|timed out)\b|\bfetch failed\b|\bsocket hang up\b|\breset by peer\b/;

/**
 * Whether an envelope at the head of `text` is *reporting* a failure.
 *
 * Every envelope family goes through this, because the hole is the same in all
 * of them: punctuation says the response is shaped like a report, and nothing
 * says it is one. `Network error: recovery is already covered by the retry
 * wrapper` and `API Error: connection handling was reviewed` are both completed
 * observations that satisfy the shape.
 *
 * What separates them from a real failure is grammar. A CLI's detail is a
 * fragment naming a condition — "upstream closed", "TLS handshake failed",
 * "ECONNRESET". An observer's is a clause predicating about one — "recovery
 * **is** already covered". A clause is admitted only when it names a concrete
 * failure, which is why CONCRETE_FAILURE excludes the generic nouns the prose
 * itself is built from — `connection`, `socket`, and the bare noun `timeout`,
 * which a sentence about raising one uses exactly as often as a failure does.
 *
 * `requireCondition` is the difference between the families: `api|http|request`
 * is an envelope that fronts a dead socket and a refused request identically,
 * so it needs a network condition before it counts at all, while `fetch|network
 * |connection` names the condition itself and needs none. A genuine 5xx behind
 * an API envelope does not depend on this path — the status patterns below
 * catch it whatever its prose looks like.
 *
 * This errs towards missing: "Network error: the endpoint is behind a firewall"
 * is a real failure it rejects. That is the direction the whole detector errs
 * in, and the cheap one — a miss leaves today's behaviour in place, while a
 * false positive requeues completed work and pauses the generator.
 */
function envelopeReportsAFailure(
  envelope: RegExp,
  text: string,
  requireCondition: boolean
): boolean {
  const match = envelope.exec(text);
  if (match === null) {
    return false;
  }

  const detail = text.slice(match[0].length).trim();

  if (requireCondition && !NETWORK_CONDITION.test(detail) && !STREAM_CUT.test(detail)) {
    return false;
  }

  if (detail === '' || !DETAIL_IS_A_CLAUSE.test(detail)) {
    return true;
  }

  return CONCRETE_FAILURE.test(detail) || STREAM_CUT.test(detail);
}

export function isTransportFailureObserverOutput(raw: unknown): boolean {
  if (typeof raw !== 'string' || raw.trim() === '') {
    return false;
  }

  if (/<(observation|summary)\b/i.test(raw) || /<skip_summary\b/i.test(raw)) {
    return false;
  }

  // 401/403 is a credential problem, not a transport one. Leave it to the auth
  // detector so the user still gets the /login remediation instead of a silent
  // retry against a provider that will keep refusing.
  if (isAuthFailureObserverOutput(raw)) {
    return false;
  }

  const text = raw.toLowerCase().replace(/\s+/g, ' ').trim();

  // Every pattern below is anchored, without exception. The child hands its
  // failure back as the WHOLE response, so an error shape at the start is what
  // separates it from an observer narrating a past incident — and a narrative
  // is exactly what an unanchored token search catches. "The observer noted
  // that fetch failed during the previous deploy" is a completed no-op batch,
  // not a dead network.
  //
  // Anchoring can under-detect, if a future CLI prefixes its error with a
  // timestamp or a log level. That is the safe direction to be wrong in: a
  // missed detection is the behaviour that already exists today, while a false
  // positive requeues the batch AND pauses the generator, which is a retry loop.
  return (
    // "Fetch error …", "Network error …", "Connection error …" — the noun is
    // itself the condition, so no separate diagnosis is needed. The envelope
    // must still be REPORTING an error rather than naming one: an error report
    // ends there or introduces its detail with punctuation, while prose
    // continues into a sentence. "Connection error handling was reviewed" is a
    // completed observation, and anchoring alone does not catch it — the
    // narrative starts with the token.
    envelopeReportsAFailure(ENVELOPE_IS_A_REPORT.fetchNetworkConnection, text, false) ||
    // "API Error", "HTTP error" and "Request error" are envelopes, not
    // diagnoses: they front a dead socket and a refused request identically,
    // and the two want opposite handling. Requeuing a 400 or an unknown model
    // is a loop — it will fail the same way on every retry — so the envelope
    // only counts once the message also names a network condition. A genuine
    // 5xx still arrives, through the status patterns below.
    // The report test applies here too. Without it, "API error handling for
    // connection resets was reviewed" satisfies both halves — it opens with the
    // envelope and mentions a condition — while being ordinary prose.
    envelopeReportsAFailure(ENVELOPE_IS_A_REPORT.apiHttpRequest, text, true) ||
    // "Error: socket hang up" — but not "Error: no such file or directory".
    envelopeReportsAFailure(ENVELOPE_IS_A_REPORT.bareError, text, true) ||
    // Node's own shapes: "connect ECONNREFUSED 127.0.0.1:443".
    /^(?:connect|getaddrinfo|read|write|socket)\b.*\b(?:econnrefused|econnreset|etimedout|enotfound|enetunreach|ehostunreach|epipe|econnaborted|eai_again|eproto)\b/.test(text) ||
    // The bare code, or the bare phrase, as the entire message.
    /^(?:econnrefused|econnreset|etimedout|enotfound|enetunreach|ehostunreach|epipe|econnaborted|eai_again|eproto)\b/.test(text) ||
    /^(?:fetch failed|socket hang up|connectionrefused)\b/.test(text) ||
    // The CLI's stream-cut message as the ENTIRE response, with or without its
    // "API Error:" envelope (#3460). Anchored at both ends: prose that merely
    // opens with the phrase ("Connection closed mid-response handling was
    // reviewed") is a completed observation.
    /^(?:api error:\s*)?connection closed mid-response\.?(?:\s*the response above may be incomplete\.?)?$/.test(text) ||
    // A deadline reported as the entire response. Anchored at both ends too:
    // "timed out" alone is common in prose about retries, and the envelope
    // check above needs a network condition that this wording never names.
    /^(?:api|request) error:\s*request timed out\.?$/.test(text) ||
    // A 5xx reported as the response itself.
    /^(?:api|http|request)\s*(?:error\s*)?:?\s*5\d{2}\b/.test(text) ||
    /^request failed with\s+5\d{2}\b/.test(text) ||
    /^status\s*[:=]?\s*5\d{2}\b/.test(text) ||
    /^5\d{2}\s+(?:internal server error|bad gateway|service unavailable|gateway timeout)\b/.test(text)
  );
}
