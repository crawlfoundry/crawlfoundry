import { useState } from 'react'
import { ReviewReason, type ReviewEntry, type ReviewList } from '@crawlfoundry/contracts/task-work'
import { Button, Icon, Pager, type SymbolName } from '@crawlfoundry/ui'
import { ConnectSearch } from './action-impact.tsx'
import { managesSite } from './automation-api.ts'
import { usePage } from './context.ts'
import { LoadProblem, useCommand } from './evidence.tsx'
import { pagerText } from './overview-pager.ts'
import { Pane, Problem } from './suggestions-scene.tsx'
import { archivePage, useSuggestionArchive, useSuggestionCommands } from './suggestions-api.ts'
import { archiveSubject, day, reasonName, reasonText } from './suggestions-words.ts'

type Names = (packageId: string) => string | undefined
const keyOf = (entry: ReviewEntry) => entry.decisionId ?? entry.packageId ?? (entry.ref ?? '') + entry.at
const own = (entry: ReviewEntry) =>
  entry.decisionId && ReviewReason.safeParse(entry.reason).success ? entry.decisionId : undefined

export function useArchive() {
  const [page, turn] = useState(1)
  return { page, turn, query: useSuggestionArchive(page) }
}

// What was declined or resolved itself, each with its reason and date.
export function Archive({
  on,
  archive: { page, turn, query },
  nameOf,
  openPlan,
  back,
}: {
  on: boolean
  archive: ReturnType<typeof useArchive>
  nameOf: Names
  openPlan: () => void
  // A suggestion is open again.
  back: (ref: string | undefined) => void
}) {
  const { t, locale, data, site, href, openSite } = usePage()
  const commands = useSuggestionCommands()
  const command = useCommand('suggestion-archive')
  const [asked, ask] = useState<string>()
  const { items = [], total = 0 } = query.data ?? {}
  const manages = managesSite(data, site)
  function fetchBack(entry: ReviewEntry) {
    const decisionId = own(entry)
    ask(keyOf(entry))
    command.run<unknown>(
      () =>
        decisionId ? commands.decide({ kind: 'undo', decisionId }) : commands.restore(entry.packageId!),
      () => {
        if (items.length === 1 && page > 1) turn(page - 1)
        back(decisionId && entry.ref)
      },
    )
  }
  return (
    <Pane id="archive" on={on} over={t('sgArchiveHint')} title={t('sgArchiveTitle')}>
      {query.isError ? (
        <LoadProblem query={query} />
      ) : query.data && !total ? (
        <p className="sg-lead">{t('sgArchiveEmpty')}</p>
      ) : (
        <ul className="sg-archive" aria-busy={!query.data}>
          {items.map((entry) => {
            const { packageId, number, action, at } = entry
            const key = keyOf(entry)
            const known = packageId && nameOf(packageId)
            const name = known ?? (action ? t(`sgTitle_${action}`) : t('acTask'))
            const subject = archiveSubject(t, entry)
            const back =
              site.canStart && (own(entry) || (packageId && entry.reason !== 'planned' && manages))
            return (
              <li key={key}>
                <div>
                  {packageId ? (
                    <Button
                      variant="link"
                      href={href('/action', { site: site.workspaceId, task: packageId })}
                      onClick={() => openSite(site, '/action', { task: packageId })}
                    >
                      {name}
                    </Button>
                  ) : (
                    <strong>{name}</strong>
                  )}
                  {subject && <small title={subject}>{subject}</small>}
                  {number && <small>#{number}</small>}
                </div>
                <div>
                  <b>{reasonName(t, entry)}</b>
                  <small>{reasonText(t, locale, entry)}</small>
                </div>
                <time dateTime={new Date(at).toISOString()}>{day(locale, at)}</time>
                {back && (
                  <Button
                    aria-label={t('sgFetchOf', { task: subject ? name + ' · ' + subject : name })}
                    disabled={command.busy}
                    onClick={() => fetchBack(entry)}
                  >
                    {t('sgFetch')}
                  </Button>
                )}
                {asked === key && command.error !== undefined && (
                  <Problem error={command.error} openPlan={openPlan} />
                )}
              </li>
            )
          })}
        </ul>
      )}
      {total > archivePage && (
        <Pager
          compact
          page={page}
          pageSize={archivePage}
          total={total}
          change={(next) => turn(next.page)}
          text={pagerText(t, locale)}
        />
      )}
    </Pane>
  )
}

const icons = {
  crawl: 'audit',
  search: 'search',
  rankings: 'trend',
  competition: 'globe',
  backlinks: 'link',
  content: 'pages',
} as const satisfies Record<ReviewList['sources'][number]['source'], SymbolName>

// Nothing is worth a task. It says what was looked at and what was held back, never more.
export function Nothing({ on, list: { sources, held } }: { on: boolean; list: ReviewList }) {
  const { t, locale, site } = usePage()
  const seen = held.reduce((sum, { count }) => sum + count, 0)
  const searchless = sources.some(({ source, connected }) => source === 'search' && !connected)
  return (
    <Pane id="none" on={on} title={t('sgNone')}>
      <p className="sg-lead">
        {seen ? t('sgNoneHeld', { count: seen }) : t('sgNoneHint')} {searchless && t('sgNoSearch')}
      </p>
      <div className="sg-checked">
        <section>
          <h3>{t('sgChecked')}</h3>
          <ul className="sg-sources">
            {sources.map(({ source, connected, quantity, checkedAt }) => (
              <li key={source} data-off={!connected || undefined}>
                <Icon name={icons[source]} />
                <strong>{t(`sgSource_${source}`)}</strong>
                <span>
                  {connected
                    ? t(`sgAmount_${source}`, { n: quantity })
                    : t(source === 'search' ? 'sgNotConnected' : 'sgNoData')}
                </span>
                <span>{connected && checkedAt ? day(locale, checkedAt) : '–'}</span>
              </li>
            ))}
          </ul>
        </section>
        {seen > 0 && (
          <section>
            <h3>{t('sgHeld')}</h3>
            <ul className="sg-held">
              {[...held]
                .sort((a, b) => b.count - a.count)
                .map(({ reason, count }) => (
                  <li key={reason}>
                    <span>{t(`reviewHold_${reason}`)}</span>
                    <b>{count.toLocaleString(locale)}</b>
                  </li>
                ))}
            </ul>
          </section>
        )}
      </div>
      {searchless && site.canStart && (
        <div className="sg-connect">
          <ConnectSearch view={null} primary />
        </div>
      )}
    </Pane>
  )
}
