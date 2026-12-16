import { useEffect, useState } from 'react'
import { type DocumentInfo } from '@crawlfoundry/contracts/documents'
import { Badge, Button, Check, DataTable } from '@crawlfoundry/ui'
import { displayDate, usePage } from './context.ts'
import {
  available,
  category,
  chamber,
  scopeLabel,
  status,
  today,
  validity,
  type SourceGroup,
} from './knowledge-index.ts'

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

export function SourcesTable({ groups, open, day }: Shared & { groups: SourceGroup[] }) {
  const { t } = usePage()
  const [expanded, expand] = useState<string>()
  return (
    <div className="kn-sources">
      <DataTable
        caption={t('knSources')}
        rows={groups}
        identify={(group) => group.key}
        columns={[
          {
            id: 'source',
            title: t('source'),
            mobile: true,
            display: (group) => (
              <Button
                variant="link"
                icon={expanded === group.key ? 'expand' : 'next'}
                aria-expanded={expanded === group.key}
                onClick={() => expand(expanded === group.key ? undefined : group.key)}
              >
                <bdi>{group.profile ? t('knManual') : (group.origin ?? t('knNoSource'))}</bdi>
              </Button>
            ),
          },
          {
            id: 'scope',
            title: t('knChamber'),
            mobile: true,
            display: (group) => t(scopeLabel(group.scope)),
          },
          {
            id: 'review',
            title: t('knSourceEntries'),
            display: (group) =>
              t('knSourceCoverage', {
                total: group.entries.length,
                ready: group.entries.filter((item) => available(item, day)).length,
              }),
          },
          {
            id: 'date',
            title: t('knChanged'),
            numeric: true,
            display: (group) => <Changed at={group.updatedAt} />,
          },
        ]}
        detail={(group) =>
          expanded === group.key && (
            <ul className="kn-linked">
              {group.entries.map((row) => (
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
          )
        }
        empty={null}
      />
    </div>
  )
}
