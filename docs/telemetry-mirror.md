# PostHog to Tinybird pilot

This is the overlap stage of [#7324](https://github.com/thedotmack/claude-mem/pull/7324).
PostHog remains the reporting source. With no pilot credential, nothing is sent
to the relay and the PostHog payload is unchanged.

## Enroll and roll back

1. Verify the first-party relay, retention and deletion procedure, operator
   consent, and spend limits before using real data. Test with synthetic data
   first. Keep general releases, shared viewers and CI unenrolled.
2. On a participating installation or **isolated** hosted viewer only, provision
   `CLAUDE_MEM_TELEMETRY_MIRROR_TOKEN` with the pilot relay bearer (at least 32
   characters). Never use a Tinybird key. Restart long-running processes. A
   viewer host setting applies to that instance's visitors. The viewer skips
   the mirror for DNT or GPC requests. Existing worker and CLI consent gates
   and the error opt-out still apply. Debug mode disables the mirror.
3. Confirm a synthetic event with the same UUID and timestamp at both ends.
   Revoke the bearer at the relay to stop forwarding immediately. To remove
   the additional requests, unset the variable and restart enrolled processes.
   PostHog requires no recovery step.

## What to compare

The worker, CLI and hosted viewer mark eligible PostHog events with
`properties.cmem_mirror_source` (`worker`, `cli`, `viewer`). Compare those
events against the relay's facts, using the same half-open UTC event-time
window. Use the event UUID, name, source, millisecond timestamp, pseudonymous
subject and numeric release version when available. The relay receives the
existing anonymous, install or setup ID to derive the subject. It receives
no arbitrary properties, URLs, message bodies, stack traces, account links
or PostHog credentials. Exceptions are counts only.

Worker delivery is best effort, up to 20 rows per request with a 200-row queue.
The worker rechecks consent at send, drains within its existing shutdown
deadline and reports dropped or unconfirmed rows by count. A timeout can mean
an accepted write. Never replay blindly. Count missing and extra UUIDs in
both directions and investigate duplicates and field differences.

This sample cannot establish retention, identity stitching, backfill, old
client coverage or dashboard parity. Keep those as separate release gates.
Compare at least seven complete days and reconcile costs before switching
reports. Keep a rollback window before a separate decision on stopping
PostHog ingestion.
