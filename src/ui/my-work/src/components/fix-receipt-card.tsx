import { ArrowRightIcon, CheckCircle2Icon, FileCode2Icon, RouteIcon, ShieldCheckIcon } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { cn } from '@/lib/utils'
import { isFixReceiptPassStatus } from '../../../../shared/fix-receipt.ts'
import type { FixReceipt } from '@/live/work-view-api-types'
import { Panel } from './panel'

export function FixReceiptCard({ receipt, className }: { receipt: FixReceipt; className?: string }) {
  const passed = isFixReceiptPassStatus(receipt.afterStatus)
  const heading = receipt.scenarioId ?? receipt.project ?? 'Runtime Fix Receipt'

  return (
    <Panel className={cn('space-y-4', className)}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-heading text-base leading-snug font-medium text-foreground">
              {heading}
            </h3>
            {receipt.project && receipt.scenarioId && (
              <Badge variant="outline" className="font-mono text-[11px]">
                {receipt.project}
              </Badge>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Badge
            variant={passed ? 'secondary' : 'destructive'}
            data-slot="fix-receipt-status"
            className="gap-1.5 font-mono"
          >
            <span>{receipt.beforeStatus}</span>
            <ArrowRightIcon aria-hidden="true" className="size-3" />
            <span className="inline-flex items-center gap-1">
              {passed && <CheckCircle2Icon aria-hidden="true" className="size-3" />}
              {receipt.afterStatus}
            </span>
          </Badge>

          <Badge variant="outline" data-slot="fix-receipt-redacted" className="gap-1">
            <ShieldCheckIcon aria-hidden="true" className="size-3" />
            <span>{receipt.redactedCount} redacted</span>
          </Badge>
        </div>
      </div>

      {receipt.callPath.length > 0 && (
        <div className="space-y-1.5" data-slot="fix-receipt-call-path">
          <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <RouteIcon aria-hidden="true" className="size-3.5" />
            <span>Runtime call path</span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {receipt.callPath.map((hop, index) => (
              <span key={`${index}-${hop}`} className="inline-flex items-center gap-1.5">
                <Badge variant="outline" className="font-mono text-[11px]">
                  {hop}
                </Badge>
                {index < receipt.callPath.length - 1 && (
                  <ArrowRightIcon aria-hidden="true" className="size-3 text-muted-foreground" />
                )}
              </span>
            ))}
          </div>
        </div>
      )}

      {receipt.diffSummary && (
        <p
          data-slot="fix-receipt-diff-summary"
          className="rounded-lg border border-border/70 bg-surface/60 px-3 py-2 text-sm text-foreground"
        >
          {receipt.diffSummary}
        </p>
      )}

      {receipt.filesChanged.length > 0 && (
        <div className="space-y-1.5" data-slot="fix-receipt-files">
          <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <FileCode2Icon aria-hidden="true" className="size-3.5" />
            <span>Changed files ({receipt.filesChanged.length})</span>
          </div>
          <ul className="flex flex-wrap gap-1.5">
            {receipt.filesChanged.map((file) => (
              <li key={file}>
                <code className="inline-block rounded-md border border-border bg-muted/50 px-2 py-0.5 font-mono text-xs text-foreground">
                  {file}
                </code>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Panel>
  )
}
