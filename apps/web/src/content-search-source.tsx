import { Button, Icon } from '@crawlfoundry/ui'
import { useConnect } from './connect-visit.ts'
import { sourceIssue } from './source-info.tsx'
import { useSource } from './overview-sources.ts'
import { usePage } from './context.ts'
import { useFigures } from './content-parts.tsx'

// Clicks and positions need Search Console. A missing or broken connection is repaired right here.
export function useSearchSource() {
  const { site } = usePage()
  const on = site.modules?.includes('googleSearch') === true
  const { data: state } = useSource('googleSearch')
  const source = state?.source
  return {
    state,
    missing: on && !!state && !source,
    // The cause as the server reports it. A colleague's connection that still delivers is no problem.
    issue: source?.restored ? ('access' as const) : (source?.failure ?? null),
    readAt: source?.fetchedAt ?? null,
  }
}
export type SearchSource = ReturnType<typeof useSearchSource>

function Connect({ search: { state } }: { search: SearchSource }) {
  const { t } = usePage()
  const connect = useConnect()
  if (!state?.canManage) return null
  const change = !!state.source
  return (
    <Button icon="plug" onClick={() => connect('google', { change })}>
      {t(change ? 'coReconnect' : 'gcConnect')}
    </Button>
  )
}
// Below the list: what the missing connection hides.
export function SearchHint({ search }: { search: SearchSource }) {
  const { t } = usePage()
  if (!search.missing) return null
  return (
    <div className="cx-hint">
      <Icon name="plug" />
      <span className="grow">
        <b>{t('coNoClicksTitle')}</b> {t(search.state?.canManage ? 'coNoClicksText' : 'coNoClicksAsk')}
      </span>
      <Connect search={search} />
    </div>
  )
}
// Above the figures: they stand still. Only a lost access or another website needs a person,
// a limit or an outage ends by itself.
export function SearchProblem({ search }: { search: SearchSource }) {
  const { t } = usePage()
  const { day } = useFigures()
  const { issue, readAt } = search
  if (!issue) return null
  return (
    <section className="panel cx-err" role="status">
      <Icon name="warning" />
      <span className="grow">
        <b>{t('coStoppedTitle')}</b> {t(issue === 'access' ? 'coStoppedText' : sourceIssue[issue])}{' '}
        {readAt && t('coStandsFrom', { date: day(new Date(readAt).toISOString()) })}
      </span>
      {(issue === 'access' || issue === 'mismatch') && <Connect search={search} />}
    </section>
  )
}
