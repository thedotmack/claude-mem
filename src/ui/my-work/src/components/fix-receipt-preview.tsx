import { cn } from '@/lib/utils'
import type { FixReceipt } from '@/live/work-view-api-types'
import { FixReceiptCard } from './fix-receipt-card'
import { Panel } from './panel'

export const SAMPLE_FIX_RECEIPTS: readonly FixReceipt[] = [
  {
    id: 'receipt-sample-oauth',
    project: 'mcphub',
    scenarioId: 'v3_02-mcphub-ssrf-redirect-oauth',
    beforeStatus: '500',
    afterStatus: '200',
    callPath: ['POST /oauth/callback', 'handleCallback', 'validateRedirectUri', 'fetchResourceMetadata'],
    diffSummary: 'Status: 500 -> 200 | Stripped Authorization on cross-origin redirect | Added spans: validateRedirectUri | Duration: 42ms -> 18ms',
    filesChanged: ['src/utils/ssrf.ts', 'src/services/mcpService.ts'],
    redactedCount: 3,
    createdAtEpoch: 1_798_044_000_000,
  },
  {
    id: 'receipt-sample-retry',
    project: 'strands-ts',
    scenarioId: 'v3_03-strands-retry-empty-tooluse',
    beforeStatus: 'fail',
    afterStatus: 'pass',
    callPath: ['Agent.invoke', 'invokeModel', 'DefaultModelRetryStrategy.shouldRetry'],
    diffSummary: 'Status: fail -> pass | Retried EmptyToolUseError without advancing backoff attempt | Duration: 115ms -> 34ms',
    filesChanged: ['src/agent/agent.ts', 'src/retry/default-model-retry-strategy.ts'],
    redactedCount: 0,
    createdAtEpoch: 1_798_044_100_000,
  },
]

export function FixReceiptPreview({
  receipts = SAMPLE_FIX_RECEIPTS,
  title = 'Runtime Fix Receipts',
  className,
}: {
  receipts?: readonly FixReceipt[]
  title?: string
  className?: string
}) {
  return (
    <Panel title={title} className={cn('space-y-4', className)}>
      {receipts.length === 0 ? (
        <p className="text-sm text-muted-foreground">No runtime fix receipts recorded yet.</p>
      ) : (
        <div className="space-y-3" data-slot="fix-receipt-preview-list">
          {receipts.map((receipt, index) => (
            <FixReceiptCard
              key={receipt.id ?? `${receipt.scenarioId ?? receipt.project ?? 'receipt'}-${index}`}
              receipt={receipt}
            />
          ))}
        </div>
      )}
    </Panel>
  )
}
