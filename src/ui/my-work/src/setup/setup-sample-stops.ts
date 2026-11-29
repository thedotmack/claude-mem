// The sample's address switches (setup-sample.ts's header says what each plays), in a module with no imports: the page
// reads `&scan=` and `&fail=` with these lists before it loads the sample by a dynamic import, so importing them keeps
// the sample data out of the page's bundle.

/** Where `&scan=` stops the sample scan instead of finishing it. */
export const SAMPLE_SCAN_STOPS = ['consent', 'failed', 'unstarted'] as const
export type SampleScanStop = typeof SAMPLE_SCAN_STOPS[number]

/** Which hand-off `&fail=` makes fail once. */
export const SAMPLE_FAILURES = ['install', 'checkout', 'import', 'installer', 'choice', 'stop'] as const
export type SampleFailure = typeof SAMPLE_FAILURES[number]
