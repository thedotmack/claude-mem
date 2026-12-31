import { describe, it, expect } from 'bun:test';
import {
  classifyObserverOutput,
  describeObserverOutputShape,
  formatEmptyOutputReason,
  isAnthropicVerificationHoldObserverOutput,
  isAuthFailureObserverOutput,
  isContextOverflowObserverOutput,
  isOrgDisabledSubscriptionObserverOutput,
  isQuotaLimitedObserverOutput,
  isRateLimitedObserverOutput,
  isTransportFailureObserverOutput,
  previewOutput,
} from '../../src/sdk/output-classifier.js';

describe('classifyObserverOutput (plan-11 #2485)', () => {
  it('classifies valid <observation> XML as xml', () => {
    const xml = `<observation>
      <type>discovery</type>
      <title>A real finding</title>
    </observation>`;
    expect(classifyObserverOutput(xml)).toBe('xml');
  });

  it('classifies <summary> XML as xml', () => {
    expect(classifyObserverOutput('<summary><request>do x</request></summary>')).toBe('xml');
  });

  it('classifies <skip_summary/> as xml', () => {
    expect(classifyObserverOutput('<skip_summary reason="nothing to do"/>')).toBe('xml');
  });

  it('classifies empty string as idle', () => {
    expect(classifyObserverOutput('')).toBe('idle');
  });

  it('classifies whitespace-only output as idle', () => {
    expect(classifyObserverOutput('   \n\t  ')).toBe('idle');
  });

  it('classifies a non-string as idle (fail-safe)', () => {
    expect(classifyObserverOutput(undefined)).toBe('idle');
    expect(classifyObserverOutput(null)).toBe('idle');
  });

  it('classifies conversational prose as prose', () => {
    expect(classifyObserverOutput('Skipping — repeated log scan with no new findings.')).toBe('prose');
  });

  it('classifies former poison marker strings as ordinary prose', () => {
    expect(classifyObserverOutput('This session has been exhausted, I cannot continue.')).toBe('prose');
    expect(classifyObserverOutput('Error: prompt is too long for this model.')).toBe('prose');
    expect(classifyObserverOutput('I hit the context window, so there is no XML.')).toBe('prose');
  });

  it('does not let former poison markers override XML-shaped output', () => {
    expect(classifyObserverOutput('session exhausted <observation></observation>')).toBe('xml');
  });
});

describe('isQuotaLimitedObserverOutput', () => {
  it('detects Claude weekly-limit prose', () => {
    expect(
      isQuotaLimitedObserverOutput('Claude usage limit reached. Your weekly limit will reset soon.'),
    ).toBe(true);
  });

  it('detects subscription quota prose', () => {
    expect(
      isQuotaLimitedObserverOutput('Your subscription quota has been exhausted. Please try again after it resets.'),
    ).toBe(true);
  });

  it('detects the wordings Claude Code actually writes on a limit hit', () => {
    expect(
      isQuotaLimitedObserverOutput("You've hit your session limit · resets 5:50pm (America/Los_Angeles)"),
    ).toBe(true);
    expect(
      isQuotaLimitedObserverOutput(
        "You've reached your Fable 5 limit. Run /usage-credits to continue or switch models with /model.",
      ),
    ).toBe(true);
    expect(
      isQuotaLimitedObserverOutput(
        "You're out of usage credits. Run /usage-credits to keep using Fable 5 or /model to switch models.",
      ),
    ).toBe(true);
  });

  it('detects the Anthropic API credit-balance wording returned as assistant text', () => {
    // #4632: on an API key with no credit, the SDK returns the billing notice
    // as the whole assistant response instead of raising an error.
    expect(isQuotaLimitedObserverOutput('Credit balance is too low')).toBe(true);
    expect(
      isQuotaLimitedObserverOutput(
        'Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.',
      ),
    ).toBe(true);
  });

  it('detects the credit-balance notice inside the CLI 400 envelope', () => {
    expect(
      isQuotaLimitedObserverOutput(
        'API Error: 400 {"error":{"type":"invalid_request_error","message":"Your credit balance is too low to access the Anthropic API."}}',
      ),
    ).toBe(true);
  });

  it('does not treat prose that merely narrates a low credit balance as quota prose', () => {
    expect(
      isQuotaLimitedObserverOutput(
        'The deploy failed because the credit balance is too low on the staging key; nothing was recorded.',
      ),
    ).toBe(false);
  });

});

describe('isRateLimitedObserverOutput (#5428)', () => {
  // The exact reply the reporter's observer received from Claude Code.
  const REPORTED_429_REPLY =
    'API Error: Request rejected (429) · The request was rate limited. Its source could not be identified. Retry after the indicated delay.';

  it('detects a Claude provider 429 returned as reply text', () => {
    // The CLI prints the rate limit as the assistant response instead of
    // throwing. That text used to classify as prose, and the second reply
    // confirmed the queued batch away.
    expect(isRateLimitedObserverOutput(REPORTED_429_REPLY)).toBe(true);
    expect(isRateLimitedObserverOutput('API Error: 429 Too Many Requests')).toBe(true);
    expect(
      isRateLimitedObserverOutput(
        'API Error: 429 {"type":"error","error":{"type":"rate_limit_error","message":"Number of request tokens has exceeded your per-minute rate limit"}}',
      ),
    ).toBe(true);
    expect(
      isRateLimitedObserverOutput(
        'The request was rate limited. Its source could not be identified. Retry after the indicated delay.',
      ),
    ).toBe(true);
  });

  it('is a throttle, not a spent allowance or a transport failure', () => {
    // A quota match would book the half-hour quota cooldown for a throttle.
    expect(isQuotaLimitedObserverOutput(REPORTED_429_REPLY)).toBe(false);
    expect(isQuotaLimitedObserverOutput('API Error: 429 Too Many Requests')).toBe(false);
    expect(isTransportFailureObserverOutput(REPORTED_429_REPLY)).toBe(false);
    expect(isTransportFailureObserverOutput('API Error: 429 Too Many Requests')).toBe(false);
  });

  it('does not treat a 429 or rate-limit wording in ordinary prose, a file count, or XML as a rate limit', () => {
    expect(isRateLimitedObserverOutput('You have 429 files to review')).toBe(false);
    expect(isRateLimitedObserverOutput('No observations to record.')).toBe(false);
    expect(isRateLimitedObserverOutput('API Error: 4290 records were imported')).toBe(false);
    expect(
      isRateLimitedObserverOutput(
        'The retry notes mention status 429, but this batch completed with nothing new to store.',
      ),
    ).toBe(false);
    expect(
      isRateLimitedObserverOutput('The request was rate limited during testing; nothing new to record.'),
    ).toBe(false);
    expect(
      isRateLimitedObserverOutput('Fixed the bug where the request was rate limited. Retry after the indicated delay.'),
    ).toBe(false);
    expect(
      isRateLimitedObserverOutput('The request was rate limited. Logged nothing new for this batch.'),
    ).toBe(false);
    expect(
      isRateLimitedObserverOutput(
        'The request was rate limited. Its source could not be identified. Retry after the indicated delay. Then we fixed it.',
      ),
    ).toBe(false);
    expect(
      isRateLimitedObserverOutput(
        '<observation><title>Request rejected (429)</title><narrative>The request was rate limited.</narrative></observation>',
      ),
    ).toBe(false);
  });
});

describe('isQuotaLimitedObserverOutput (continued)', () => {
  it('does not treat XML that mentions a limit as quota prose', () => {
    expect(
      isQuotaLimitedObserverOutput(
        '<observation><title>Hit the session limit while testing</title></observation>',
      ),
    ).toBe(false);
  });

  it('does not treat context-window prose as quota prose', () => {
    expect(
      isQuotaLimitedObserverOutput('I hit the context window and cannot produce valid XML.'),
    ).toBe(false);
  });

  it('does not treat ordinary observer prose as quota prose', () => {
    expect(isQuotaLimitedObserverOutput('No observations to record.')).toBe(false);
  });

  it('does not treat prose that mentions a session limit or credits as quota prose', () => {
    expect(isQuotaLimitedObserverOutput('The application session limit is configurable.')).toBe(false);
    expect(
      isQuotaLimitedObserverOutput('Nothing to record: the test wallet ran out of credits by design.'),
    ).toBe(false);
    // The notices themselves still match.
    expect(isQuotaLimitedObserverOutput('Session limit reached ∙ resets 5pm')).toBe(true);
    expect(isQuotaLimitedObserverOutput("You're out of credits.")).toBe(true);
  });
});

describe('isAuthFailureObserverOutput', () => {
  it('detects common authentication-failure prose', () => {
    expect(isAuthFailureObserverOutput('Failed to authenticate. API Error: 401')).toBe(true);
    expect(isAuthFailureObserverOutput('Authentication failed with HTTP 403.')).toBe(true);
    expect(isAuthFailureObserverOutput('Authentication failure; please run /login.')).toBe(true);
    expect(isAuthFailureObserverOutput('Please run /login to authenticate again.')).toBe(true);
    expect(isAuthFailureObserverOutput('Authentication required, run /login to continue.')).toBe(true);
    expect(isAuthFailureObserverOutput('401 Unauthorized')).toBe(true);
    expect(isAuthFailureObserverOutput('403 Forbidden')).toBe(true);
    expect(isAuthFailureObserverOutput('Status: 401')).toBe(true);
    expect(isAuthFailureObserverOutput('Request failed with 403')).toBe(true);
  });

  it('detects a refusal behind the CLI\'s own lead-in', () => {
    expect(isAuthFailureObserverOutput('Please run /login · API Error: 401 {"type":"error"}')).toBe(true);
    expect(isAuthFailureObserverOutput('Claude Code returned an error result: Failed to authenticate. API Error: 401')).toBe(true);
    expect(isAuthFailureObserverOutput('Error: 401 Unauthorized')).toBe(true);
  });

  it('does not treat a reply about a 401 in the observed work as the observer being signed out', () => {
    for (const reply of [
      'No observation recorded: the test only confirmed that an expired token gets HTTP 401.',
      'Skipping. The login endpoint returned 401 Unauthorized as expected.',
      'Nothing new to record. The user only reworded the "Authentication failed" banner.',
      'The curl call shows status 403 again, already covered by an earlier observation.',
    ]) {
      expect(isAuthFailureObserverOutput(reply)).toBe(false);
    }
  });

  it('detects the organization-disabled subscription notice (#4677)', () => {
    // Returned as the whole assistant response when the account's org has
    // disabled Claude subscription access for Claude Code.
    const notice =
      'Your organization has disabled Claude subscription access for Claude Code · Use an Anthropic API key instead, or ask your admin to enable access';
    expect(isAuthFailureObserverOutput(notice)).toBe(true);
    // Disjoint from the quota and transport detectors: transport defers to
    // auth, and quota must not claim an account-policy refusal.
    expect(isQuotaLimitedObserverOutput(notice)).toBe(false);
    expect(isTransportFailureObserverOutput(notice)).toBe(false);
  });

  it('does not treat prose narrating an organization policy as an auth failure', () => {
    expect(
      isAuthFailureObserverOutput(
        'The admin explained that your organization has disabled Claude subscription access for Claude Code, so nothing was recorded.',
      ),
    ).toBe(false);
    // Opens with the notice's words but runs on: an observation, not the CLI.
    expect(
      isAuthFailureObserverOutput(
        'Your organization has disabled Claude subscription access for Claude Code, so we updated the setup guide to use API keys.',
      ),
    ).toBe(false);
  });

  it('matches the org notice alone or with its own remediation only', () => {
    expect(isOrgDisabledSubscriptionObserverOutput('Your organization has disabled Claude subscription access for Claude Code')).toBe(true);
    expect(isOrgDisabledSubscriptionObserverOutput('Your organization has disabled Claude subscription access for Claude Code.')).toBe(true);
    expect(isOrgDisabledSubscriptionObserverOutput('Not logged in · Please run /login')).toBe(false);
    expect(isAuthFailureObserverOutput('Not logged in · Please run /login')).toBe(true);
  });

  it('does not classify XML, ordinary prose, or unrelated numeric output as auth failure', () => {
    expect(isAuthFailureObserverOutput('<observation><title>HTTP 401</title></observation>')).toBe(false);
    expect(isAuthFailureObserverOutput('The request returned 500 and produced no XML.')).toBe(false);
    expect(isAuthFailureObserverOutput('No observations to record.')).toBe(false);
    expect(isAuthFailureObserverOutput('Please run /login in the observed project instructions.')).toBe(false);
    expect(isAuthFailureObserverOutput('The project authentication guide says to run /login before testing.')).toBe(false);
  });
});

describe('isAnthropicVerificationHoldObserverOutput (#5251)', () => {
  const response = "API Error: Your account can't receive replies from Claude right now. You can find the next step in the Anthropic Verification Portal: https://portal.anthropic.com/verify?org=org-fixture";

  it('recognises the complete Claude CLI verification-hold response', () => {
    expect(isAnthropicVerificationHoldObserverOutput(response)).toBe(true);
  });

  it('does not match an observation discussing account verification', () => {
    expect(isAnthropicVerificationHoldObserverOutput('<observation><title>Account verification</title><narrative>The portal returned an API Error.</narrative></observation>')).toBe(false);
    expect(isAnthropicVerificationHoldObserverOutput('The account cannot receive replies from Claude until verification is complete.')).toBe(false);
  });
});

describe('isContextOverflowObserverOutput (#3800)', () => {
  it('recognises the exact wording reported in the field', () => {
    // The reporter logged this verbatim, 2,264 times in one day.
    expect(isContextOverflowObserverOutput('Prompt is too long')).toBe(true);
  });

  it('recognises other provider phrasings of a context-window overflow', () => {
    expect(isContextOverflowObserverOutput('Input is too long')).toBe(true);
    expect(isContextOverflowObserverOutput('The conversation is too long.')).toBe(true);
    expect(isContextOverflowObserverOutput(
      "This model's maximum context length is 200000 tokens."
    )).toBe(true);
    expect(isContextOverflowObserverOutput('context window exceeded')).toBe(true);
    expect(isContextOverflowObserverOutput(
      'Your messages exceed the context window for this model.'
    )).toBe(true);
    expect(isContextOverflowObserverOutput(
      'Please reduce the length of the messages and try again.'
    )).toBe(true);
  });

  it('does not classify XML output as overflow, even when it discusses long prompts', () => {
    expect(isContextOverflowObserverOutput(
      '<observation><title>Prompt is too long</title></observation>'
    )).toBe(false);
    expect(isContextOverflowObserverOutput('<skip_summary/>')).toBe(false);
  });

  it('does not classify empty, unrelated, quota, or auth prose as overflow', () => {
    expect(isContextOverflowObserverOutput('')).toBe(false);
    expect(isContextOverflowObserverOutput('   ')).toBe(false);
    expect(isContextOverflowObserverOutput(42)).toBe(false);
    expect(isContextOverflowObserverOutput('No observations to record.')).toBe(false);
    expect(isContextOverflowObserverOutput('The file is too long to read in one go.')).toBe(false);
    expect(isContextOverflowObserverOutput(
      'You have reached your Claude usage limit. Try again later.'
    )).toBe(false);
    expect(isContextOverflowObserverOutput('Authentication failed; run /login.')).toBe(false);
  });

  it('is disjoint from the quota and auth classifiers on real overflow text', () => {
    const overflow = 'Prompt is too long';
    expect(isContextOverflowObserverOutput(overflow)).toBe(true);
    expect(isQuotaLimitedObserverOutput(overflow)).toBe(false);
    expect(isAuthFailureObserverOutput(overflow)).toBe(false);
  });
});

describe('previewOutput', () => {
  it('collapses whitespace and trims', () => {
    expect(previewOutput('  hello\n\n  world  ')).toBe('hello world');
  });

  it('truncates long output and reports remaining length', () => {
    const long = 'x'.repeat(300);
    const preview = previewOutput(long, 50);
    expect(preview.startsWith('x'.repeat(50))).toBe(true);
    expect(preview).toContain('+250 chars');
  });

  it('describes non-string input', () => {
    expect(previewOutput(42)).toContain('non-string');
  });
});

describe('isAuthFailureObserverOutput recognises the CLI signed-out wording (#3606)', () => {
  // Reported from a 25-session fleet: after a reboot logged the default
  // ~/.claude profile out, every batch came back as this prose. None of the
  // existing patterns mention it — they all key on the word "authentication" —
  // so the response fell through to the prose branch, which calls
  // confirmClaimedMessages. 857 batches were confirmed and dropped over three
  // hours, and no observation was written.
  const SIGNED_OUT = [
    'Not logged in · Please run /login',
    'Not logged in',
    'Invalid API key · Please run /login',
    'Please run /login',
    // The status line may stand alone, or introduce its remediation.
    'Not logged in.',
    'Not logged in: run /login',
    'Not logged in — Please run /login',
  ];

  for (const output of SIGNED_OUT) {
    it(`preserves the batch for: ${output}`, () => {
      expect(isAuthFailureObserverOutput(output)).toBe(true);
    });
  }

  // The same words in a completed observation must stay prose. Preserving a
  // batch that already succeeded pauses the generator and retries it, so a
  // false positive here is the mirror of the bug being fixed.
  const NARRATIVE = [
    'The observer noted the session was not logged in during the reboot window.',
    'Please run /login in the observed project instructions.',
    'The project authentication guide says to run /login before testing.',
    'Documented that "Not logged in" is the wording the CLI uses when signed out.',
    // Reported on review: anchoring alone does not separate the CLI's status
    // line from an observation that OPENS with the same words. Preserving one
    // of these resets a batch that already succeeded and pauses the generator.
    'Not logged in during the reboot window; the observer recorded no new findings.',
    'Not logged in. The observer recorded no new findings for this batch.',
    'Not logged in sessions were reviewed and the retry path documented.',
    // Reported on the second review round: a separator after the status is
    // not enough either, so the status must be the WHOLE response.
    'Not logged in — the observer recorded nothing new.',
    'Not logged in: sessions were reviewed and the retry path documented.',
    'Not logged in · the reboot window is documented in the runbook.',
  ];

  for (const prose of NARRATIVE) {
    it(`leaves prose alone: ${prose.slice(0, 45)}…`, () => {
      expect(isAuthFailureObserverOutput(prose)).toBe(false);
    });
  }

  it('still leaves XML alone', () => {
    expect(isAuthFailureObserverOutput('<observation><title>Not logged in</title></observation>')).toBe(false);
  });
});

describe('isTransportFailureObserverOutput (#3752)', () => {
  it('classifies the CLI error the child returns instead of crashing', () => {
    // Verbatim from the issue report.
    expect(isTransportFailureObserverOutput(
      'API Error: Connection refused - a firewall or proxy may be blocking it (ConnectionRefused)'
    )).toBe(true);
  });

  it('classifies the #6927 TLS verification failure as transport, not observer prose', () => {
    expect(isTransportFailureObserverOutput(
      'API Error: Unable to connect to API: SSL certificate verification failed (UNABLE_TO_VERIFY_LEAF_SIGNATURE).'
    )).toBe(true);
    expect(isTransportFailureObserverOutput(
      '<observation><title>SSL certificate verification failed</title></observation>'
    )).toBe(false);
  });

  it('classifies the common transport surfaces', () => {
    expect(isTransportFailureObserverOutput('connect ECONNREFUSED 127.0.0.1:443')).toBe(true);
    expect(isTransportFailureObserverOutput('getaddrinfo ENOTFOUND api.anthropic.com')).toBe(true);
    expect(isTransportFailureObserverOutput('fetch failed')).toBe(true);
    expect(isTransportFailureObserverOutput('Error: socket hang up ECONNRESET')).toBe(true);
    expect(isTransportFailureObserverOutput('API Error: 503 Service Unavailable')).toBe(true);
    expect(isTransportFailureObserverOutput('Request failed with 502')).toBe(true);
  });

  // A false positive requeues the batch AND pauses the generator, so the
  // detector has to stay off observer narrative that merely discusses network
  // failure — exactly the kind of thing this project's own observations say.
  it('does not classify observer prose that merely talks about connectivity', () => {
    expect(isTransportFailureObserverOutput(
      'Traced the flake to a proxy that drops idle sockets; the retry now handles the connection reset.'
    )).toBe(false);
    expect(isTransportFailureObserverOutput('No observations to record.')).toBe(false);
    expect(isTransportFailureObserverOutput('')).toBe(false);
    expect(isTransportFailureObserverOutput(null)).toBe(false);
  });

  it('does not steal XML output', () => {
    expect(isTransportFailureObserverOutput(
      '<observation><title>fetch failed on cold start</title></observation>'
    )).toBe(false);
  });

  // 401/403 must keep reaching the auth branch, which gives the user a /login
  // remediation instead of retrying against a provider that will keep refusing.
  it('leaves authentication failures to the auth detector', () => {
    expect(isTransportFailureObserverOutput('API Error: 401 Unauthorized')).toBe(false);
    expect(isTransportFailureObserverOutput('Authentication failed. Please run /login to authenticate.')).toBe(false);
  });
});


describe('isTransportFailureObserverOutput rejects narrative (review on #3752)', () => {
  // The three cases the reviewer reproduced. Each contains a transport term
  // that an unanchored search matched, and each is an ordinary completed
  // observation — confirming it is correct, requeueing it is a retry loop.
  const NARRATIVES = [
    'The observer noted that fetch failed during the previous deploy and the rollback restored service.',
    'The observer documented ECONNRESET on the idle pool and the fix that followed.',
    'The observer recorded that the upstream returned HTTP 503 for four minutes.',
  ];

  for (const prose of NARRATIVES) {
    it(`does not classify: ${prose.slice(0, 44)}…`, () => {
      expect(isTransportFailureObserverOutput(prose)).toBe(false);
    });
  }

  it('still classifies the same terms when they lead the response', () => {
    expect(isTransportFailureObserverOutput('fetch failed')).toBe(true);
    expect(isTransportFailureObserverOutput('ECONNRESET')).toBe(true);
    expect(isTransportFailureObserverOutput('HTTP 503 Service Unavailable')).toBe(true);
    expect(isTransportFailureObserverOutput('503 Service Unavailable')).toBe(true);
    expect(isTransportFailureObserverOutput('socket hang up')).toBe(true);
  });

  it('does not classify a narrative that merely opens with the word error', () => {
    expect(isTransportFailureObserverOutput(
      'Error handling in the fetch layer was reviewed; no changes were needed.'
    )).toBe(false);
  });
});

describe('isTransportFailureObserverOutput separates envelope from diagnosis (review on #3752)', () => {
  // `API Error:` is what the CLI prefixes to everything it failed at. It fronts
  // a dead socket and a rejected request the same way, and the two want
  // opposite handling: the transport branch resets the claimed batch to pending
  // and aborts the session for a later retry, which for a request the server
  // understood and refused is a loop that never terminates.
  const PERSISTENT = [
    'API Error: 400 Bad Request',
    'API Error: invalid model',
    'API Error: model not found: claude-nonexistent',
    'HTTP error: 404 Not Found',
    'Request error: unsupported parameter "max_tokens"',
    'API Error: 422 Unprocessable Entity',
  ];

  for (const output of PERSISTENT) {
    it(`does not requeue a persistent failure: ${output}`, () => {
      expect(isTransportFailureObserverOutput(output)).toBe(false);
    });
  }

  // The same envelope, now naming a condition that means the request never got
  // an answer. These must still requeue.
  const TRANSPORT = [
    'API Error: Connection refused - a firewall or proxy may be blocking it (ConnectionRefused)',
    'API Error: fetch failed',
    'API Error: socket hang up',
    'HTTP error: ETIMEDOUT',
    'Request error: getaddrinfo ENOTFOUND api.anthropic.com',
    'API Error: TLS handshake failed',
    'API Error: 503 Service Unavailable',
    'Request error: 502',
  ];

  for (const output of TRANSPORT) {
    it(`still requeues: ${output}`, () => {
      expect(isTransportFailureObserverOutput(output)).toBe(true);
    });
  }

  // The nouns that ARE the condition need no separate diagnosis — but they do
  // have to be reporting an error rather than naming one.
  it('keeps the self-describing envelopes free of a condition requirement', () => {
    expect(isTransportFailureObserverOutput('Fetch error: upstream closed')).toBe(true);
    expect(isTransportFailureObserverOutput('Network error')).toBe(true);
    expect(isTransportFailureObserverOutput('Connection error - ECONNRESET')).toBe(true);
    expect(isTransportFailureObserverOutput('Connection error: peer reset the stream')).toBe(true);
  });

  // Anchoring does not save the self-describing envelopes: this prose STARTS
  // with the token. Reported on the first round of this branch, and the whole
  // reason the report test exists.
  const ENVELOPE_PROSE = [
    'Connection error handling was reviewed; no changes were needed.',
    'Network error recovery is already covered by the retry wrapper.',
    'Fetch error paths were consolidated into one helper.',
    'API error handling for connection resets was reviewed.',
    'Request error messages now include the socket address.',
  ];

  for (const prose of ENVELOPE_PROSE) {
    it(`does not requeue completed prose: ${prose.slice(0, 40)}…`, () => {
      expect(isTransportFailureObserverOutput(prose)).toBe(false);
    });
  }

  // Punctuation does not make an envelope a report — the narrative can be
  // punctuated too. Reported on this branch after the rebase; the unpunctuated
  // list above was the whole test, so a colon walked straight through it.
  const PUNCTUATED_ENVELOPE_PROSE = [
    'Network error: recovery is already covered by the retry wrapper',
    'Connection error: handling was reviewed, and no changes were needed',
    'Fetch error: paths were consolidated into one helper',
    'Network error: connection handling is being refactored this sprint',
  ];

  for (const prose of PUNCTUATED_ENVELOPE_PROSE) {
    it(`does not requeue punctuated prose: ${prose.slice(0, 40)}…`, () => {
      expect(isTransportFailureObserverOutput(prose)).toBe(false);
    });
  }

  // The API and bare-`Error:` families had the same hole, and a network
  // condition did not close it: the generic noun the prose is *about* is the
  // same noun the condition list is made of.
  const PUNCTUATED_ENVELOPE_PROSE_WITH_CONDITION = [
    'API Error: connection handling was reviewed',
    'HTTP error: the socket timeout has been raised to 30s',
    'Request error: proxy support was added to the client',
    'Error: connection pooling is now handled by the driver',
  ];

  for (const prose of PUNCTUATED_ENVELOPE_PROSE_WITH_CONDITION) {
    it(`does not requeue an explained condition: ${prose.slice(0, 40)}…`, () => {
      expect(isTransportFailureObserverOutput(prose)).toBe(false);
    });
  }

  // The 5xx path is independent of all of this, which is what makes the clause
  // test affordable on the API family: a real server failure is still caught
  // however its prose reads.
  it('still reports a 5xx behind an API envelope, clause or not', () => {
    expect(
      isTransportFailureObserverOutput('API Error: 503 Service Unavailable, the gateway is down')
    ).toBe(true);
    expect(isTransportFailureObserverOutput('Request error: 502')).toBe(true);
  });

  // …and the clause test must not swallow a real failure that happens to be
  // written as one. A concrete failure word re-admits it; a generic network
  // noun deliberately does not, since that is what the prose above is made of.
  it('still reports a clause that names a concrete failure', () => {
    expect(
      isTransportFailureObserverOutput('Connection error: the connection was reset by peer')
    ).toBe(true);
    expect(
      isTransportFailureObserverOutput('Network error: the provider is unreachable')
    ).toBe(true);
    expect(
      isTransportFailureObserverOutput('Fetch error: the request has timed out')
    ).toBe(true);
  });

  // A 4xx must not slip through on the strength of an unrelated number.
  it('does not treat a 4xx as retryable because a 5xx-shaped number appears later', () => {
    expect(isTransportFailureObserverOutput('API Error: 400 Bad Request')).toBe(false);
    expect(isTransportFailureObserverOutput('API Error: 429 Too Many Requests')).toBe(false);
  });
});

// #3460 (danemil): CLI stream cuts and deadlines that the anchored detector
// missed. Each was classified prose, so its claimed batch was confirmed away.
describe('isTransportFailureObserverOutput — CLI stream cuts and deadlines (#3460)', () => {
  const cliFailures = [
    'API Error: Connection closed mid-response. The response above may be incomplete.',
    'API Error: Connection closed mid-response',
    'Connection closed mid-response. The response above may be incomplete.',
    'API ERROR:   Connection   Closed\n  Mid-Response.',
    'API Error: Request timed out.',
    'Request error: request timed out',
    'API Error: premature close',
    'Error: premature close',
    'Error: stream ended unexpectedly',
  ];
  for (const output of cliFailures) {
    it(`preserves the batch for: ${output.replace(/\s+/g, ' ').slice(0, 60)}`, () => {
      expect(isTransportFailureObserverOutput(output)).toBe(true);
    });
  }

  // The same words inside an observer's narrative must stay prose: a false
  // positive requeues completed work and pauses the generator.
  const prose = [
    'The Read tool failed with ECONNRESET while fetching the config file.',
    'Connection closed mid-response handling was reviewed and is covered by the retry wrapper.',
    'The observed test run showed the stream ended unexpectedly; the retry wrapper now handles it.',
    'API Error: request timed out handling was added to the retry wrapper',
    'Request timed out errors are now retried with backoff.',
  ];
  for (const output of prose) {
    it(`leaves prose alone: ${output.slice(0, 50)}…`, () => {
      expect(isTransportFailureObserverOutput(output)).toBe(false);
    });
  }

  it('does not steal XML that mentions a dropped connection', () => {
    expect(
      isTransportFailureObserverOutput(
        '<observation><title>Connection closed mid-response in the retry path</title></observation>'
      )
    ).toBe(false);
    expect(
      isTransportFailureObserverOutput('<skip_summary reason="premature close in observed code"/>')
    ).toBe(false);
  });
});

describe('describeObserverOutputShape and formatEmptyOutputReason (#3454)', () => {
  it('returns no-content-blocks for null', () => {
    const r = describeObserverOutputShape(null);
    expect(r.shape).toBe('no-content-blocks');
    expect(r.blockKinds).toEqual([]);
    expect(formatEmptyOutputReason(r)).toBe('no-content-blocks');
  });

  it('returns no-content-blocks for undefined', () => {
    const r = describeObserverOutputShape(undefined);
    expect(r.shape).toBe('no-content-blocks');
    expect(formatEmptyOutputReason(r)).toBe('no-content-blocks');
  });

  it('returns unrecognized-content for a plain object', () => {
    const r = describeObserverOutputShape({});
    expect(r.shape).toBe('unrecognized-content');
    expect(r.blockKinds).toEqual([]);
    expect(formatEmptyOutputReason(r)).toBe('unrecognized-content');
  });

  it('returns unrecognized-content for a number', () => {
    const r = describeObserverOutputShape(42);
    expect(r.shape).toBe('unrecognized-content');
  });

  it('returns no-content-blocks for an empty array', () => {
    const r = describeObserverOutputShape([]);
    expect(r.shape).toBe('no-content-blocks');
    expect(r.blockKinds).toEqual([]);
  });

  it('returns text for a non-blank string', () => {
    const r = describeObserverOutputShape('<observation/>');
    expect(r.shape).toBe('text');
    expect(r.blockKinds).toEqual([]);
    expect(formatEmptyOutputReason(r)).toBeUndefined();
  });

  it('returns blank-text for whitespace string', () => {
    const r = describeObserverOutputShape('   ');
    expect(r.shape).toBe('blank-text');
    expect(formatEmptyOutputReason(r)).toBe('blank-text');
  });

  it('returns text for array with non-blank text block', () => {
    const r = describeObserverOutputShape([{ type: 'text', text: 'hello' }]);
    expect(r.shape).toBe('text');
    expect(r.blockKinds).toEqual(['text']);
    expect(formatEmptyOutputReason(r)).toBeUndefined();
  });

  it('returns blank-text for array with blank text block', () => {
    const r = describeObserverOutputShape([{ type: 'text', text: '' }]);
    expect(r.shape).toBe('blank-text');
    expect(r.blockKinds).toEqual(['text']);
    expect(formatEmptyOutputReason(r)).toBe('blank-text');
  });

  it('returns non-text-blocks-only(tool_use) for tool_use block', () => {
    const r = describeObserverOutputShape([{ type: 'tool_use', name: 'bash', input: {} }]);
    expect(r.shape).toBe('non-text-blocks-only');
    expect(r.blockKinds).toEqual(['tool_use']);
    expect(formatEmptyOutputReason(r)).toBe('non-text-blocks-only(tool_use)');
  });

  it('returns non-text-blocks-only(thinking,tool_use) for mixed non-text blocks', () => {
    const r = describeObserverOutputShape([
      { type: 'thinking', thinking: 'thought' },
      { type: 'tool_use', name: 'bash', input: {} },
    ]);
    expect(r.shape).toBe('non-text-blocks-only');
    expect(r.blockKinds).toEqual(['thinking', 'tool_use']);
    expect(formatEmptyOutputReason(r)).toBe('non-text-blocks-only(thinking,tool_use)');
  });

  it('whitelist boundary: unknown type becomes "other" and output contains no input substring', () => {
    const malicious = 'wat-<script>alert(1)</script>';
    const r = describeObserverOutputShape([{ type: malicious }]);
    expect(r.shape).toBe('non-text-blocks-only');
    expect(r.blockKinds).toEqual(['other']);
    const reason = formatEmptyOutputReason(r);
    expect(reason).toBe('non-text-blocks-only(other)');
    expect(reason).not.toContain(malicious);
  });

  it('totality: nested array [[]]] does not throw', () => {
    expect(() => describeObserverOutputShape([[]])).not.toThrow();
  });

  it('totality: array with null element does not throw', () => {
    expect(() => describeObserverOutputShape([null])).not.toThrow();
    const r = describeObserverOutputShape([null]);
    expect(r.blockKinds).toContain('other');
  });

  it('totality: array of primitives does not throw', () => {
    expect(() => describeObserverOutputShape([1, 'raw', true, undefined])).not.toThrow();
    const r = describeObserverOutputShape([1, 'raw', true, undefined]);
    expect(r.blockKinds).toEqual(['other']);
  });

  it('totality: array with plain object (no type) does not throw', () => {
    expect(() => describeObserverOutputShape([{}])).not.toThrow();
    const r = describeObserverOutputShape([{}]);
    expect(r.blockKinds).toContain('other');
  });

  it('totality: block with throwing type getter does not throw', () => {
    const evil = Object.defineProperty({}, 'type', {
      get() { throw new Error('boom'); },
    });
    expect(() => describeObserverOutputShape([evil])).not.toThrow();
    const r = describeObserverOutputShape([evil]);
    expect(r.blockKinds).toContain('other');
  });

  it('totality: block with throwing text getter does not throw (Preservation Invariant 2)', () => {
    const block = Object.defineProperties({}, {
      type: { get() { return 'text'; }, enumerable: true },
      text: { get() { throw new Error('boom'); }, enumerable: true },
    });
    expect(() => describeObserverOutputShape([block])).not.toThrow();
    const r = describeObserverOutputShape([block]);
    expect(r.blockKinds).toContain('text');
    expect(r.shape).toBe('blank-text');
  });
});
