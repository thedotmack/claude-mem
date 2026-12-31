// A rule's words for people, said one way wherever a rule is listed: My Rules and Find work.
import { interpolate } from '@/lib/i18n'
import type { OwnerRule, RuleScope } from '@/data-rules'
import type { Translate } from '@/components/bits'
import { thenAfterWhen } from '../../../../services/work-view/rule-files.mjs'

/** A rule as one line: "When {when}: {then}", or its then alone where no when was recorded. */
export const ruleLineWords = (rule: Pick<OwnerRule, 'when' | 'then'>, t: Translate) => rule.when.trim()
  ? interpolate(t('When {when}: {then}'), { when: rule.when.trim(), then: thenAfterWhen(rule.then.trim()) })
  : rule.then.trim()

/** Where a rule applies: Everywhere, "In {repo}", or the situation's own name. */
export const ruleScopeWords = (scope: RuleScope, t: Translate) => scope.tier === 'everywhere' ? t('Everywhere')
  : scope.tier === 'project' ? interpolate(t('In {name}'), { name: scope.name }) : scope.name
