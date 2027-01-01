import type { RunSummary } from '@crawlfoundry/contracts/keyword-discovery'
import { usePage } from './context.ts'

type Named = Pick<RunSummary, 'name' | 'seeds'>

// What a research is called: its own name, else its first keyword and how many follow.
// hidden: the keywords this leaves out.
export function runName({ name, seeds }: Named) {
  const [first = '', ...others] = seeds
  return name
    ? { text: name, more: 0, hidden: seeds }
    : { text: first, more: others.length, hidden: others }
}

// Only the name or the keyword shortens. The number of the others always stays.
export function RunTitle({ run }: { run: Named }) {
  const { t } = usePage()
  const { text, more } = runName(run)
  return (
    <span className="run-title" title={run.seeds.join(', ')}>
      <bdi>{text}</bdi>
      {more > 0 && <span className="run-more"> {t('kdRunMore', { count: more })}</span>}
    </span>
  )
}
