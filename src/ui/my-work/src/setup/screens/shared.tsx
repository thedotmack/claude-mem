import { ArrowLeftIcon, CopyIcon, ExternalLinkIcon, InfoIcon } from 'lucide-react'
import { useEffect, useState, type ComponentProps, type ReactNode, type Ref, type RefObject } from 'react'
import { SaveButton } from '@/components/save-button'
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleFoldTrigger } from '@/components/ui/collapsible'
import { interpolate, useI18n } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { PRIVATE_WORK_VIEW_URL } from '../../../../../shared/setup-funnel.ts'
import type { SetupFailure, SetupFailureKind } from '../setup-data'
import type { SetupBackWait } from '../setup-flow'
import openaiMark from '../assets/agents/chatgpt.webp'
import claudeMark from '../assets/agents/claude.webp'
import geminiMark from '../assets/agents/gemini.webp'
import grokMark from '../assets/agents/grok-bot.webp'
import hermesMark from '../assets/agents/hermes.webp'
import openclawMark from '../assets/agents/openclaw.webp'

export function PrivateWorkViewLink() {
  const { t } = useI18n()
  return <a className="connection-guide" href={PRIVATE_WORK_VIEW_URL} target="_blank" rel="noopener noreferrer">
    {t('Open your private Work View')}<ExternalLinkIcon aria-hidden="true" />
  </a>
}

/**
 * A setup screen's title in My Work's page title type (design pass Phase 12: setup looks like the app): the same
 * classes My Work's pages give their h1 (components/app-shell.tsx), 34px on a phone and clamp(38px, 3.55vw, 53px) from
 * 768px. Screens that draw their own title block (launch, workspace) use it too.
 */
export const SETUP_TITLE_CLASS = 'text-page-title-phone md:text-page-title'

/** Every screen's title block: one title size and one lead size per width. The page moves focus to the h1. */
export function PageHeading({ id, title, lead }: { id: string; title: ReactNode; lead?: ReactNode }) {
  return (
    <div className="page-heading">
      <h1 id={id} tabIndex={-1} className={SETUP_TITLE_CLASS}>{title}</h1>
      {lead && <p className="lead">{lead}</p>}
    </div>
  )
}

/**
 * The tools whose own logo is a file in setup/assets/agents: claude.webp is Claude's (Claude.ai) and chatgpt.webp is
 * ChatGPT's, as the marks were assigned before Phase 8. No two tools share a logo (E12): Claude Code and Codex, which
 * borrowed those two, and every tool without a file show the letters of their name in a neutral tile. No invented logos.
 */
const TOOL_LOGOS: Partial<Record<string, string>> = {
  'claude-ai': claudeMark, chatgpt: openaiMark,
  'gemini-cli': geminiMark, openclaw: openclawMark, hermes: hermesMark, 'grok-bot': grokMark,
}

/** Words that name a tool's form rather than the tool: "Codex CLI" is Codex, "Devin CLI / Desktop" is Devin. */
const FORM_WORDS = new Set(['cli', 'desktop'])

/**
 * Two letters that tell the tools apart: the initials of a two-word name ("Claude Code" → "CC", "DeepSeek Harness" →
 * "DH"), otherwise the first letter and the next consonant ("Codex" → "Cd", "Copilot" → "Cp", "Cursor" → "Cr"), so
 * tools sharing a first letter still differ. A tool named two ways ("Codex", "Codex CLI") keeps one mark.
 */
function nameLetters(name: string): string {
  const words = name.trim().split(/[\s/]+/).filter((word) => word && !FORM_WORDS.has(word.toLowerCase()))
  if (words.length > 1) return `${words[0][0]}${words[1][0]}`.toUpperCase()
  const word = words[0] || name.trim() || '?'
  const next = word.slice(1).match(/[^aeiouy\W_]/i)?.[0] ?? word.slice(1, 2)
  return `${word[0].toUpperCase()}${next.toLowerCase()}`
}

/** Letters for a tool whose name rule would match another tool's: MiniMax Code and Muse Code are both "MC". */
const TOOL_LETTERS: Partial<Record<string, string>> = { mcode: 'MM' }

/** One mark per tool, the same on every screen (E12). Decorative: the tool's name always sits beside it. */
export function ToolMark({ id, name, className }: { id: string; name: string; className?: string }) {
  const logo = TOOL_LOGOS[id]
  return (
    <span className={cn('tool-mark', !logo && 'is-letters', className)} aria-hidden="true">
      {logo ? <img src={logo} alt="" width={64} height={64} /> : TOOL_LETTERS[id] ?? nameLetters(name)}
    </span>
  )
}

/** The look of a setup button: the screen's one filled button, an outlined one, or quiet text. */
type SetupButtonLook = 'primary' | 'outline' | 'text'
const SETUP_BUTTON_CLASS: Record<SetupButtonLook, string> = { primary: 'primary', outline: 'secondary', text: 'text-action' }

/**
 * The shared Button (its touch size, cursors, aria-disabled and busy behaviour): `bare` drops the primitive's own look
 * and setup.css draws the filled, outlined or text one from My Work's tokens, as Codex draws its `.btn.primary`, `.btn`
 * and `.textbtn` (design pass Phase 12).
 */
export function SetupButton({ look = 'primary', className, type = 'button', ...props }: ComponentProps<typeof Button> & { look?: SetupButtonLook }) {
  return <Button type={type} variant="bare" className={cn(SETUP_BUTTON_CLASS[look], className)} {...props} />
}

/** The one line a screen shows beside a dimmed button, saying what it waits for (D6). Dimmed buttons point at it. */
export const SETUP_WAITING_LINE_ID = 'setup-waiting-line'

/**
 * Why a dimmed Back waits. Both stay true for as long as Back is dimmed: the scan moves on by itself when it finishes
 * and Back turns on if it stops, and the import screen shows only while the import runs.
 */
const BACK_WAIT_WORDS: Record<SetupBackWait, string> = {
  scan: 'Back waits while the scan runs.',
  import: 'Back waits while the import runs.',
}

/** Back on a screen: where it goes, and what it waits for while it is dimmed. */
export interface SetupBack { onBack: () => void; waitsFor: SetupBackWait | null }

/**
 * Every screen's bottom row, in Codex's order (design pass Phase 12, design.css `.footeracts`): the screen's way forward
 * first (its one filled button, then any outlined one), then Back in one outlined style, then the line saying what a
 * dimmed button waits for, then the screen's quiet text links (`after`). Left-aligned; on a phone the buttons share the
 * row and the links wrap under them.
 */
export function SetupActions({ back, start, waiting, after, className, children, ref }: {
  back?: SetupBack | null
  /** What the first screen, which has no Back, keeps on the row's left (the install's reinstall choice). */
  start?: ReactNode
  waiting?: ReactNode
  /** Quiet text links after Back ("Annual or local setup"). */
  after?: ReactNode
  className?: string; children?: ReactNode
  /** The row itself, for a screen that scrolls it into view (SetupRefusal). */
  ref?: Ref<HTMLDivElement>
}) {
  const { t } = useI18n()
  const line = waiting ?? (back?.waitsFor ? t(BACK_WAIT_WORDS[back.waitsFor]) : null)
  return (
    <div ref={ref} className={cn('setup-actions', className)}>
      {start && <div className="setup-actions-start">{start}</div>}
      <div className="setup-actions-forward">{children}</div>
      {back && (
        <SetupButton look="outline" className="setup-back" onClick={back.onBack}
          aria-disabled={back.waitsFor ? true : undefined} aria-describedby={back.waitsFor && line ? SETUP_WAITING_LINE_ID : undefined}>
          <ArrowLeftIcon aria-hidden="true" />{t('Back')}
        </SetupButton>
      )}
      {line && <p id={SETUP_WAITING_LINE_ID} className="setup-waiting">{line}</p>}
      {after}
    </div>
  )
}

/**
 * A refused hand-off on the screen that sends it again (setup-page.tsx HandOffFailure 'screen'): the page's alert, drawn
 * right above that screen's bottom row, whose button then says "Retry saving choice" (design pass Phase 12, Codex D16).
 * The alert lands where the button was and pushes the row down, below the first screen at 390 × 844 and at 1440 × 900
 * (measured 2026-11-29 on the sample), so when it appears the page scrolls just far enough to show `row` again (the
 * screen passes its bottom row, SetupActions' `ref`): the outcome and its one retry are on screen together.
 */
export function SetupRefusal({ row, children }: { row: RefObject<HTMLElement | null>; children: ReactNode }) {
  useEffect(() => { row.current?.scrollIntoView({ block: 'nearest' }) }, [row])
  return <div className="setup-refusal">{children}</div>
}

/**
 * The second line of a failed request: what to check, by what went wrong (plan G17). The worker refuses a setup
 * request when setup is not where this page thinks it is (409: the installer applied a choice, setup finished, the
 * scan is past that question) or a part of it is not ready yet (503), so the check is a reload, which reads where
 * setup is now. The worker's own reason stays under Details.
 */
const FAILURE_CHECK: Record<SetupFailureKind, string> = {
  unreachable: 'Can’t reach claude-mem on this computer. It may be restarting. Wait a moment, then try again.',
  refused: 'claude-mem is running but turned this down. This page may be out of date: reload it, then try again.',
  page: 'This page ran into a problem. Reload it, then try again.',
}

/**
 * A failure in plain words (plan G17): what failed, what to check, then the raw cause folded under Details in
 * monospace, then a way on when the failure has one of its own. An alert, because it stops what the person was doing.
 * A failed request passes `failure`: its kind words the check (unless the screen gives its own) and its raw words fill Details.
 */
export function SetupError({ title, check, failure, detail = failure?.detail, action, className }: {
  title: ReactNode; check?: ReactNode; failure?: SetupFailure | null; detail?: string | null; action?: ReactNode; className?: string
}) {
  const { t } = useI18n()
  return (
    <Alert variant="destructive" role="alert" className={cn('setup-error', className)}>
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>
        <p>{check ?? (failure && t(FAILURE_CHECK[failure.kind]))}</p>
        {detail && (
          <Collapsible className="setup-error-details">
            <CollapsibleFoldTrigger>{t('Details')}</CollapsibleFoldTrigger>
            {/* forceMount: the raw words stay in the document while folded (hidden), as a closed <details> kept them. */}
            <CollapsibleContent forceMount className="setup-error-detail"><pre className="font-terminal">{detail}</pre></CollapsibleContent>
          </Collapsible>
        )}
      </AlertDescription>
      {action && <AlertAction>{action}</AlertAction>}
    </Alert>
  )
}

/**
 * The line under a text box whose text was cut to its cap (format.ts `capText`, setup-search.ts `keptNoteText`): what
 * was kept, so nothing is cut silently. `max` is how many characters were kept: the box's cap when it counts characters,
 * or the kept text's length when the cap is in bytes.
 */
export function CutNotice({ id, max }: { id: string; max: number }) {
  const { t } = useI18n()
  return <p id={id} className="setup-hint" role="status"><InfoIcon aria-hidden="true" />{interpolate(t('Only the first {count} characters are kept.'), { count: max.toLocaleString('en-US') })}</p>
}

/**
 * Text to copy with its copy button (Finish Setup's MCP URL, Checkout's device code), and a status line under them that
 * says how the copy went. The button says what happens, a copy: Copying…, Copied, Not copied; nothing says Saving or
 * Saved (nothing is saved). The copy resolves false when it failed, so the button shows no check and the status line
 * says what to do. The caller words each part, so the catalog test sees every literal; `children` sit between the row
 * and the status line.
 */
export function CopyText({ text, label, buttonLabel, copiedStatus, notCopiedStatus, className, valueClassName, statusClassName, buttonClassName = 'secondary', children }: {
  text: string
  /** The button's words ("Copy URL"). */
  label: string
  /** What a screen reader hears for the button, when its words alone do not say what is copied. */
  buttonLabel?: string
  copiedStatus: string
  /** What to do when the clipboard refused ("Select and copy the URL above."). */
  notCopiedStatus: string
  /** The row that holds the text and its button. */
  className: string
  valueClassName?: string
  statusClassName: string
  /** The copy button's look: setup's `secondary` (setup.css) by default; My Work passes its Button classes. */
  buttonClassName?: string
  children?: ReactNode
}) {
  const { t } = useI18n()
  const [copied, setCopied] = useState<boolean | null>(null)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      return true
    } catch {
      setCopied(false)
      return false
    }
  }
  return (
    <>
      <div className={className}>
        <code className={valueClassName}>{text}</code>
        <SaveButton type="button" className={buttonClassName} onClick={copy} aria-label={buttonLabel}
          icon={<CopyIcon aria-hidden="true" />} savingLabel={t('Copying…')} savedLabel={t('Copied')} notSavedLabel={t('Not copied')}>{label}</SaveButton>
      </div>
      {children}
      <p className={statusClassName} role="status" aria-live="polite">{copied === null ? '' : copied ? copiedStatus : notCopiedStatus}</p>
    </>
  )
}
