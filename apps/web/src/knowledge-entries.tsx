import { useEffect, useState } from 'react'
import type { Browse, DocumentInfo, KnowledgeSource } from '@crawlfoundry/contracts/documents'
import { Badge, Button, Check, DataTable, type Column } from '@crawlfoundry/ui'
import { displayDate, usePage } from './context.ts'
import { RequestError } from './api.ts'
import { ResultPanel, useSiteQuery } from './feature-state.tsx'
import {
  available,
  category,
  chamber,
  collectNotes,
  scopeLabel,
  sourceKey,
  status,
  today,
  validity,
} from './knowledge-index.ts'
import { Side } from './knowledge-brief-side.tsx'

export function useToday() {
  const [day, setDay] = useState(today)
  useEffect(() => {
    const refresh = () => setDay(today())
    const tomorrow = Date.parse(day) + 86_400_000
    const timer = setTimeout(refresh, Math.max(1, tomorrow - Date.now() + 1))
    document.addEventListener('visibilitychange', refresh)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [day])
  return day
}

export function Review({ note, day }: { note: NonNullable<DocumentInfo['note']>; day: string }) {
  const { t, locale } = usePage()
  const state = status(note, day)
  const tone = { ready: 'teal', expired: 'red', upcoming: 'amber', open: 'neutral' } as const
  const label = {
    ready: 'knReviewed',
    expired: 'knExpired',
    upcoming: 'knUpcoming',
    open: 'knOpen',
  } as const
  return (
    <span title={validity(note, t, locale)}>
      <Badge tone={tone[state]}>{t(label[state])}</Badge>
    </span>
  )
}

function Changed({ at }: { at: number }) {
  const { locale } = usePage()
  const date = new Date(at)
  return (
    <time dateTime={date.toISOString()} title={displayDate(at, locale)}>
      {new Intl.DateTimeFormat(locale, {
        day: 'numeric',
        month: 'short',
        ...(date.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }),
      }).format(date)}
    </time>
  )
}
type Shared = { day: string; open: (id: string) => void }
type Selection = { selected: Set<string>; toggle: (row: DocumentInfo, checked: boolean) => void }

export function EntriesTable({
  rows,
  day,
  open,
  selection,
}: Shared & { rows: DocumentInfo[]; selection?: Selection }) {
  const { t } = usePage()
  return (
    <DataTable
      caption={t('knTitle')}
      rows={rows}
      identify={(row) => row.id}
      columns={[
        {
          id: 'name',
          title: t('knEntry'),
          mobile: true,
          display: (row) => (
            <div className="kn-entry">
              {selection && (
                <Check
                  label={t('knSelect', { title: row.title })}
                  hiddenLabel
                  checked={selection.selected.has(row.id)}
                  disabled={!available(row, day)}
                  change={(checked) => selection.toggle(row, checked)}
                />
              )}
              <div>
                <Button variant="link" onClick={() => open(row.id)}>
                  <bdi>{row.title}</bdi>
                </Button>
                {(selection ||
                  row.note?.chamber === 'competitor' ||
                  row.note?.chamber === 'industry') && (
                  <div className="sub">{t(scopeLabel(chamber(row)))}</div>
                )}
              </div>
            </div>
          ),
        },
        {
          id: 'kind',
          title: t('knKind'),
          mobile: !selection,
          display: (row) => t(row.kind === 'profile' ? 'knProfile' : category(row.note)),
        },
        {
          id: 'source',
          title: t('source'),
          display: (row) =>
            row.kind === 'profile' ? t('knManual') : <bdi>{row.note?.origin ?? t('knMissing')}</bdi>,
        },
        {
          id: 'review',
          title: t('knReview'),
          mobile: Boolean(selection),
          display: (row) =>
            row.note ? (
              <Review note={row.note} day={day} />
            ) : row.kind === 'profile' && selection ? (
              <Badge tone="teal">{t('knReady')}</Badge>
            ) : (
              '–'
            ),
        },
        {
          id: 'date',
          title: t('knChanged'),
          numeric: true,
          display: (row) => <Changed at={row.updatedAt} />,
        },
      ]}
      empty={null}
    />
  )
}

type SourceView = Shared & {
  query: Browse
  revision: number | undefined
  profile: DocumentInfo | undefined
}

function SourceEntries({
  group,
  query,
  revision,
  profile,
  open,
  day,
}: SourceView & { group: KnowledgeSource }) {
  const { site, client, t } = usePage()
  const entries = useSiteQuery(
    ['knowledge-source', day, revision, sourceKey(group), query],
    async (signal) => {
      if (group.kind === 'profile') {
        if (!profile || profile.updatedAt !== group.updatedAt) throw new RequestError('conflict')
        return [profile]
      }
      const knowledge = {
        ...query.knowledge,
        grouped: undefined,
        chamber: group.chamber,
        origin: group.origin,
      }
      const { items } = await collectNotes(
        site.workspaceId,
        (page) => client.browse({ ...query, knowledge, page }, signal),
        1,
        true,
        revision,
      )
      if (
        items.length !== group.total ||
        items.some((row) => chamber(row) !== group.chamber || row.note?.origin !== group.origin)
      )
        throw new RequestError('conflict')
      return items
    },
  )
  return (
    <ResultPanel query={entries}>
      {(rows) => (
        <ul className="kn-linked">
          {rows.map((row) => (
            <li key={row.id} className="feature-row split">
              <Button variant="link" onClick={() => open(row.id)}>
                <bdi>{row.title}</bdi>
              </Button>
              {row.note ? (
                <Review note={row.note} day={day} />
              ) : (
                <Badge tone="teal">{t('knReady')}</Badge>
              )}
            </li>
          ))}
        </ul>
      )}
    </ResultPanel>
  )
}

export function SourcesTable({ groups, ...view }: SourceView & { groups: KnowledgeSource[] }) {
  const { t } = usePage()
  const [chosen, choose] = useState<string>()
  const opened = groups.find((group) => sourceKey(group) === chosen)
  const name = (group: KnowledgeSource) =>
    group.kind === 'profile' ? t('knManual') : (group.origin ?? t('knNoSource'))
  const close = () => {
    choose(undefined)
    document.querySelector<HTMLElement>('.kn-sources [aria-expanded=true]')?.focus()
  }
  const columns: Column<KnowledgeSource>[] = [
    {
      id: 'source',
      title: t('source'),
      mobile: true,
      display: (group) => (
        <Button
          variant="link"
          aria-expanded={group === opened}
          onClick={() => choose(group === opened ? undefined : sourceKey(group))}
        >
          <bdi>{name(group)}</bdi>
        </Button>
      ),
    },
    {
      id: 'scope',
      title: t('knChamber'),
      mobile: true,
      display: (group) => t(scopeLabel(group.chamber)),
    },
    {
      id: 'review',
      title: t('knSourceEntries'),
      display: (group) =>
        t('knSourceCoverage', {
          total: group.total,
          ready: group.ready,
        }),
    },
    {
      id: 'date',
      title: t('knChanged'),
      numeric: true,
      display: (group) => <Changed at={group.updatedAt} />,
    },
  ]
  return (
    <div className="kn-sources" data-side={opened && ''}>
      <DataTable
        caption={t('knSources')}
        rows={groups}
        identify={sourceKey}
        columns={opened ? columns.slice(0, 2) : columns}
        empty={null}
      />
      {opened && (
        <Side icon="document" title={name(opened)} close={close}>
          <SourceEntries {...view} group={opened} />
        </Side>
      )}
    </div>
  )
}
