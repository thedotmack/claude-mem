// The controls My Work's pages share, as Codex draws them (design pass Phases 5 to 7): the line under a page's title, a
// find box, a page's tabs, a sort choice and a quiet link. Requests, Home, Focus areas and Past focus take them from
// here, so each looks and works the same on every page.
import { useId, type ComponentProps, type ReactNode } from 'react'
import { ListFilterIcon, SearchIcon } from 'lucide-react'
import { buttonVariants } from '@/components/ui/button'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { placeLinkPress } from '@/lib/place-link'
import { cn } from '@/lib/utils'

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
    <a href={href} aria-current={current ? 'true' : undefined} onClick={placeLinkPress(onPress)} {...props}
      className="-mb-px inline-flex min-h-11 items-center gap-2 rounded-sm border-b-2 border-transparent px-0.5 py-1.5 text-place whitespace-nowrap text-muted-foreground outline-none transition-colors hover:text-place-active-foreground focus-visible:ring-3 focus-visible:ring-ring/50 aria-[current=true]:border-place-active-foreground aria-[current=true]:text-place-active-foreground">
      {label}
      {count !== undefined && <span className="rounded-md bg-muted px-1.5 py-0.5 text-xs text-muted-foreground tabular">{count}</span>}
    </a>
  )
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

/** A quiet link to another place (Codex's `.textbtn`, over the app's link button), an icon before or after its words. */
export function QuietLink({ href, onPress, children, className }: { href: string; onPress: () => void; children: ReactNode; className?: string }) {
  return (
    <a href={href} onClick={placeLinkPress(onPress)} className={cn(buttonVariants({ variant: 'link', size: 'sm' }), 'h-auto gap-1.5 px-1 text-sm md:not-pointer-coarse:min-h-9', className)}>
      {children}
    </a>
  )
}
