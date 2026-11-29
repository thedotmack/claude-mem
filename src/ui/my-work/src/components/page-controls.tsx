// The controls My Work's pages share, as Codex draws them (design pass Phases 5 to 10): the line under a page's title, a
// find box, a page's tabs, a sort choice, a list's Filter, a row's mark and words, and a quiet link. Requests, Home, Focus areas, Past focus and
// a focus area's page, My Rules and Workspace take them from here, so each looks and works the same on every page.
import { useId, type ComponentProps, type ReactNode } from 'react'
import { ListFilterIcon, SearchIcon, type LucideIcon } from 'lucide-react'
import { Button, buttonVariants } from '@/components/ui/button'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import { Label } from '@/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { interpolate, useI18n } from '@/lib/i18n'
import { placeLinkPress } from '@/lib/place-link'
import { cn } from '@/lib/utils'
import { Req } from '@/spec/req'
import { useStore, type WorkSort } from '@/store'

/** The page's line under its title (Codex's `.leadtext`). Its other props (a data attribute a test finds it by) pass on. */
export function LeadLine({ children, className, ...props }: ComponentProps<'p'>) {
  return <p className={cn('text-base text-muted-foreground md:text-lg', className)} {...props}>{children}</p>
}

/** A find box (Codex's `.searchbox`): its mark, then the words; its label is its placeholder, read by screen readers. */
export function FindBox({ label, words, onWords, className }: { label: string; words: string; onWords: (words: string) => void; className?: string }) {
  return (
    <InputGroup className={cn('bg-card', className)}>
      <InputGroupInput type="search" value={words} onChange={(event) => onWords(event.target.value)} placeholder={label} aria-label={label} className="text-base md:text-base" />
      <InputGroupAddon><SearchIcon aria-hidden="true" className="size-4.5" /></InputGroupAddon>
    </InputGroup>
  )
}

/**
 * A page's tabs (Codex's `.tabs`), named for screen readers. Each tab is a PageTab; the one shown is marked by its
 * words' colour and the line under it.
 */
export function PageTabs({ label, children }: { label: string; children: ReactNode }) {
  return <nav aria-label={label} className="flex flex-wrap items-stretch gap-x-5 border-b border-border">{children}</nav>
}

/**
 * One tab (Codex's `.tab` and its `.tagnum`): a link to its address (Back brings the last tab back), its words and, when
 * it has one, its count. The one shown is `aria-current="true"`: the bar's place is the current page. Its other props
 * (a data attribute a test finds it by) pass on.
 */
export function PageTab({ href, onPress, current, label, count, ...props }: {
  href: string; onPress: () => void; current: boolean; label: string; count?: number
} & Omit<ComponentProps<'a'>, 'href' | 'onClick' | 'children'>) {
  return (
    <a href={href} aria-current={current ? 'true' : undefined} onClick={placeLinkPress(onPress)} {...props} className={PAGE_TAB_CLASS_NAME}>
      {label}
      <TabCount count={count} />
    </a>
  )
}

/** A tab's look (Codex's `.tab`): its words, the line under the one shown (aria-current). */
const PAGE_TAB_CLASS_NAME = '-mb-px inline-flex min-h-11 items-center gap-2 rounded-sm border-b-2 border-transparent px-0.5 py-1.5 text-place whitespace-nowrap text-muted-foreground outline-none transition-colors hover:text-place-active-foreground focus-visible:ring-3 focus-visible:ring-ring/50 aria-[current=true]:border-place-active-foreground aria-[current=true]:text-place-active-foreground'

/** A tab's count (Codex's `.tagnum`), when it has one. */
function TabCount({ count }: { count?: number }) {
  return count === undefined ? null : <span className="rounded-md bg-muted px-1.5 py-0.5 text-xs text-muted-foreground tabular">{count}</span>
}

/**
 * A sort choice (Codex's "Priority order" and "Newest first" buttons): the filter mark and the order chosen, opening the
 * orders to pick from. Named for screen readers by `label`; `choices` is the one list of orders and `wordsOf` words each.
 */
export function SortSelect<Choice extends string>({ label, value, choices, wordsOf, onChange }: {
  label: string; value: Choice; choices: readonly Choice[]; wordsOf: (choice: Choice) => string; onChange: (choice: Choice) => void
}) {
  const id = useId()
  return (
    <div className="flex">
      <Label htmlFor={id} className="sr-only">{label}</Label>
      <Select value={value} onValueChange={(next) => { const choice = choices.find((entry) => entry === next); if (choice) onChange(choice) }}>
        <SelectTrigger id={id} data-sort-select="" className="font-medium"><ListFilterIcon aria-hidden="true" /><SelectValue /></SelectTrigger>
        <SelectContent position="popper" align="end">
          {choices.map((choice) => <SelectItem key={choice} value={choice}>{wordsOf(choice)}</SelectItem>)}
        </SelectContent>
      </Select>
    </div>
  )
}

/** The boards' sorts (Requests and a focus area's lists): the saved display preference (`view.sort`), in words. */
export const SORTS: { value: WorkSort; label: string }[] = [
  { value: 'attention', label: 'Needs you first' },
  { value: 'started', label: 'Newest' },
  { value: 'progress', label: 'Most progress' },
]

/**
 * The Select's value for "no choice" (null to the caller): no option is this, since statuses are CARD_GROUPS ids and
 * areas their worker ids (`fa_…`), Other's or the not-sorted word.
 */
const EVERY_OPTION = 'every'

/** One choice in a request Filter (a status, a focus area): its label over a Select of `everyWords` (none) and each option. */
export function FilterChoice<Value extends string>({ label, value, everyWords, options, onChoose }: {
  label: string; value: Value | null; everyWords: string; options: readonly { value: Value; label: string }[]; onChoose: (value: Value | null) => void
}) {
  const id = useId()
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Select value={value ?? EVERY_OPTION} onValueChange={(choice) => onChoose(options.find((option) => option.value === choice)?.value ?? null)}>
        <SelectTrigger id={id} className="w-full"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value={EVERY_OPTION}>{everyWords}</SelectItem>
          {options.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}
        </SelectContent>
      </Select>
    </div>
  )
}

/**
 * A list of requests' Filter (Codex's button; Requests' "Filter and sort", a focus area's lists' "Filter"): the list's own
 * choices first (`children`, FilterChoice each), then the closed requests instead of the open ones (only when the list
 * has some, or they are shown), then the boards' sort (SORTS, the saved display preference both share). The button
 * counts the choices that hide requests (`hiding`), in words for a screen reader. Its other props (a data attribute a
 * test finds it by) pass on to the button.
 */
export function RequestFilter({ label, hiding, closedExist, closed, onClosed, children, ...props }: {
  label: string; hiding: number; closedExist: boolean; closed: boolean; onClosed: (closed: boolean) => void; children?: ReactNode
} & Omit<ComponentProps<typeof Button>, 'children' | 'variant'>) {
  const { t } = useI18n()
  const id = useId()
  const sort = useStore((state) => state.view.sort)
  const setSort = useStore((state) => state.setSort)
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="outline" {...props}>
          <ListFilterIcon aria-hidden="true" />{label}
          {hiding > 0 && (
            <>
              <span aria-hidden="true" data-filter-count="" className="rounded-md bg-muted px-1.5 py-0.5 text-xs text-muted-foreground tabular">{hiding}</span>
              <span className="sr-only">{interpolate(t(hiding === 1 ? '{count} choice hides requests' : '{count} choices hide requests'), { count: hiding })}</span>
            </>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 gap-4">
        {children}
        {(closedExist || closed) && (
          <div className="flex items-center justify-between gap-3">
            <Label htmlFor={`${id}-closed`}>{t('Closed requests only')}</Label>
            <Switch id={`${id}-closed`} checked={closed} onCheckedChange={onClosed} />
          </div>
        )}
        <Req ids={['R4.2']}>
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-sort`}>{t('Sort')}</Label>
            <Select value={sort} onValueChange={(next) => { const chosen = SORTS.find((entry) => entry.value === next); if (chosen) setSort(chosen.value) }}>
              <SelectTrigger id={`${id}-sort`} className="w-full"><SelectValue /></SelectTrigger>
              <SelectContent>{SORTS.map(({ value, label: words }) => <SelectItem key={value} value={value}>{t(words)}</SelectItem>)}</SelectContent>
            </Select>
          </div>
        </Req>
      </PopoverContent>
    </Popover>
  )
}

/** A row's mark in its quiet square (Codex's `.sketch-icon`): Workspace's rows and My Rules' rules in use. */
export function RowMark({ icon: Icon }: { icon: LucideIcon }) {
  return <span aria-hidden="true" className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground"><Icon className="size-5" /></span>
}

/**
 * A row's words: its name, and under it a quiet line when it has one (Codex's `.rowtitle` and `.rowmeta`). `titleId`:
 * the name's id, for a control elsewhere in the row named by it (a rule's switch).
 */
export function RowWords({ title, meta, titleId }: { title: string; meta?: string | null; titleId?: string }) {
  return (
    <span className="min-w-0 flex-1">
      <span id={titleId} className="block text-row-title">{title}</span>
      {meta && <span className="mt-0.5 block text-sm font-normal text-muted-foreground">{meta}</span>}
    </span>
  )
}

/** A quiet link's look (Codex's `.textbtn`, over the app's link button): QuietLink to a place, QuietButton for what opens in place. */
const QUIET_LINK_CLASS_NAME = 'h-auto gap-1.5 px-1 text-sm md:not-pointer-coarse:min-h-9'

/** A quiet link to another place (Codex's `.textbtn`, over the app's link button), an icon before or after its words. */
export function QuietLink({ href, onPress, children, className }: { href: string; onPress: () => void; children: ReactNode; className?: string }) {
  return (
    <a href={href} onClick={placeLinkPress(onPress)} className={cn(buttonVariants({ variant: 'link', size: 'sm' }), QUIET_LINK_CLASS_NAME, className)}>
      {children}
    </a>
  )
}

/** The same quiet words as a button, for what opens on the page itself (My Rules' "Preview rules file", a dialog). */
export function QuietButton({ onPress, children }: { onPress: () => void; children: ReactNode }) {
  return <Button variant="link" size="sm" onClick={onPress} className={QUIET_LINK_CLASS_NAME}>{children}</Button>
}
