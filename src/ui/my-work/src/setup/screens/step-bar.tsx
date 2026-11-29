import { CheckIcon } from 'lucide-react'
import { useI18n } from '@/lib/i18n'
import { PROGRESS_STEP_WORDS, SETUP_PROGRESS_STEPS, progressStepState, type SetupFlowState, type RoutedSetupStep, type SetupProgressState } from '../setup-flow'

/**
 * Read after a bar step's name, so its state never rests on the mark alone. The current step says so through
 * aria-current; an upcoming one needs no words.
 */
const PROGRESS_STATE_WORDS: Record<SetupProgressState, string | null> = { done: 'completed', current: null, upcoming: null }

/**
 * The five-step bar at the top of every setup screen, every step listed from the first (plan Phase 8), drawn as Codex
 * draws it (design pass Phase 12, design.css `.steps`): a numbered mark and the step's name, a tick in the mark once the
 * person has done the step, the current step filled. A phone (setup.css) shows only the current step's name, under its
 * mark, so no name breaks inside a word in a narrow column; the other names stay for screen readers.
 */
export function SetupStepBar({ step, flow }: { step: RoutedSetupStep; flow: SetupFlowState }) {
  const { t } = useI18n()
  return (
    <nav className="step-bar" aria-label={t('Setup progress')}>
      <ol>
        {SETUP_PROGRESS_STEPS.map((item, index) => {
          const state = progressStepState(item, step, flow)
          const stateWords = PROGRESS_STATE_WORDS[state]
          return (
            <li key={item} data-state={state} aria-current={state === 'current' ? 'step' : undefined}>
              <span className="step-mark" aria-hidden="true">{state === 'done' ? <CheckIcon /> : index + 1}</span>
              <span className="step-name">{t(PROGRESS_STEP_WORDS[item])}</span>
              {stateWords && <span className="sr-only"> ({t(stateWords)})</span>}
            </li>
          )
        })}
      </ol>
    </nav>
  )
}
