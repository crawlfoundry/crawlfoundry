import { useEffect, useState, type ReactNode } from 'react'
import type { Stored } from '@crawlfoundry/contracts/documents'
import { Badge, Button, Notice, PageHeader, Panel, type Crumb, type HeaderTabs } from '@crawlfoundry/ui'
import { useAi } from './ai-display.ts'
import { displayDate, usePage } from './context.ts'
import { focusTitle, useCrumb } from './page-path.ts'
import { RemoveDocument, useDocument, useDocuments, useSave } from './documents.tsx'
import { ResultPanel } from './feature-state.tsx'
import { KnowledgeBrief } from './knowledge-brief.tsx'
import { type NoteEntry } from './knowledge-data.ts'
import { Review, useToday } from './knowledge-entries.tsx'
import { KnowledgeEditor } from './knowledge-editor.tsx'
import { category, scopeLabel, status, validity } from './knowledge-index.ts'
import { KnowledgeLibrary, libraryViews } from './knowledge-library.tsx'
import { useSiteOptions } from './site-options.ts'

const isNote = (record: Stored): record is NoteEntry => record.body.kind === 'note'

type Edit = (note: NoteEntry) => void
function Details({
  entry,
  manage,
  edit,
  area,
}: {
  entry: NoteEntry
  manage: boolean
  edit: Edit
  // The list this note comes from.
  area: Crumb
}) {
  const { t, locale, site } = usePage()
  const { body } = entry
  const { save, pending, problem, retryable } = useSave()
  const day = useToday()
  const ready = status(body, day) === 'ready'
  const editable = site.canStart
  useEffect(() => {
    focusTitle()
  }, [])
  return (
    <>
      <PageHeader
        trail={[area]}
        title={<span dir="auto">{entry.title}</span>}
        filters={
          <span className="sub">
            {t('knUpdated', { date: displayDate(entry.updatedAt, locale) })} ·{' '}
            {t('docVersion', { number: entry.version + 1 })}
          </span>
        }
        actions={editable && manage && <RemoveDocument head record={entry} done={area.open} />}
        main={
          editable && (
            <Button
              variant="primary"
              icon="edit"
              disabled={pending || retryable}
              onClick={() => edit(entry)}
            >
              {t('docEdit')}
            </Button>
          )
        }
      />
      <Panel
        className="kn-detail"
        title={t(category(body))}
        tools={
          <div className="feature-row">
            {!ready && status(body, day) !== 'open' && (
              <Badge tone={body.reviewed ? 'teal' : 'neutral'}>
                {t(body.reviewed ? 'knReviewed' : 'knOpen')}
              </Badge>
            )}
            <Review note={body} day={day} />
          </div>
        }
      >
        <div className="kn-copy">{body.content}</div>
        <dl className="kn-fields">
          <div>
            <dt>{t('source')}</dt>
            <dd>
              <bdi>{body.origin ?? t('knNoSource')}</bdi>
            </dd>
          </div>
          <div>
            <dt>{t('knChamber')}</dt>
            <dd>{t(scopeLabel(body.chamber ?? 'unknown'))}</dd>
          </div>
          <div>
            <dt>{t('knValidity')}</dt>
            <dd>{validity(body, t, locale)}</dd>
          </div>
          {body.tags.length > 0 && (
            <div>
              <dt>{t('knTags')}</dt>
              <dd className="feature-row">
                {body.tags.map((tag, i) => (
                  <span className="kn-tag" key={i}>
                    {tag}
                  </span>
                ))}
              </dd>
            </div>
          )}
        </dl>
        <div className="feature-row split kn-status">
          <span className="sub">{t(ready ? 'knAvailableHint' : 'knUnavailableHint')}</span>
          {editable && (
            <Button
              disabled={pending || retryable}
              icon={pending ? 'loading' : body.reviewed ? 'clock' : 'check'}
              onClick={() =>
                save(entry.title, { ...body, reviewed: !body.reviewed }, () => undefined, entry)
              }
            >
              {t(body.reviewed ? 'knReviewUndo' : 'knReviewNow')}
            </Button>
          )}
        </div>
      </Panel>
      {problem}
      {!editable && <p className="sub">{t('readOnly')}</p>}
    </>
  )
}

function Read({ id, manage, edit }: { id: string; manage: boolean; edit: Edit }) {
  const { t, site, search } = usePage()
  const query = useDocument('note', id)
  const area = useCrumb()(t('knTitle'), '/wissen', {
    site: site.workspaceId,
    status: search.status,
    page: search.page,
    filter: search.filter,
  })
  const head = <PageHeader title={t('exdNote')} trail={[area]} />
  return (
    <div className="stack">
      <ResultPanel query={query} head={head}>
        {(entry) =>
          entry.workspaceId === site.workspaceId && isNote(entry) ? (
            <Details manage={manage} edit={edit} entry={entry} area={area} />
          ) : (
            <>
              {head}
              <Notice title={t('notAvailable')} alert />
            </>
          )
        }
      </ResultPanel>
    </div>
  )
}

// The company profile used to have a page. It is the top of the company page now.
function ToCompany() {
  const { site, go } = usePage()
  useEffect(() => go('/wissen', { site: site.workspaceId }, true), [])
  return null
}

function Notes({
  manage,
  edit,
  add,
  head,
}: {
  manage: boolean
  edit: Edit
  add: () => void
  head: (add: (() => void) | undefined) => ReactNode
}) {
  const { search, site, t } = usePage()
  const profiles = useDocuments('profile')
  const id = search.entry?.toLowerCase()
  return (
    <ResultPanel query={profiles} head={!id && head(add)}>
      {({ items, workspaceId }) =>
        workspaceId !== site.workspaceId ||
        items.some((item) => item.kind !== 'profile' || item.workspaceId !== site.workspaceId) ? (
          <Notice title={t('notAvailable')} alert />
        ) : !id ? (
          <KnowledgeLibrary add={add} head={head} profile={items[0]} />
        ) : items[0]?.id === id ? (
          <ToCompany />
        ) : (
          <Read id={id} manage={manage} edit={edit} />
        )
      }
    </ResultPanel>
  )
}

export function Knowledge() {
  const { t, site, search, go, href } = usePage()
  const options = useSiteOptions()
  // Reading the whole website and its profile is the only purchase here, and an AI does it.
  const ai = useAi()
  const [editing, edit] = useState<NoteEntry>()
  if (editing && site.canStart)
    return <KnowledgeEditor previous={editing} close={() => edit(undefined)} />
  const target = (tab: 'company' | 'notes') => ({
    site: site.workspaceId,
    ...(tab === 'notes' && { status: 'note' }),
  })
  // An address of its own for something new, so the notes and other pages can lead there.
  const asked = search.entry === 'proposal' || search.entry === 'new' ? search.entry : undefined
  const company = !libraryViews.some((view) => view === search.status) && (!search.entry || !!asked)
  const add = () => go('/wissen', { site: site.workspaceId, entry: 'new' })
  const tabs: HeaderTabs<'company' | 'notes'> = {
    label: t('knTitle'),
    items: [
      { id: 'company', label: t('kxCompany') },
      { id: 'notes', label: t('kxNotes') },
    ],
    selected: company ? 'company' : 'notes',
    change: (tab) => go('/wissen', target(tab)),
    href: (tab) => href('/wissen', target(tab)),
  }
  const head = (act: (() => void) | undefined) => (
    <PageHeader
      title={t('knTitle')}
      tabs={tabs}
      main={
        site.canStart && (
          <Button icon="plus" disabled={!act} onClick={act}>
            {t('kxAddShort')}
          </Button>
        )
      }
    />
  )
  return (
    <ResultPanel query={options} head={head(undefined)}>
      {({ canManage, canBuy }) =>
        company ? (
          <KnowledgeBrief canManage={canManage} canBuy={canBuy && ai} head={head} asked={asked} />
        ) : (
          <Notes manage={canManage} edit={edit} add={add} head={head} />
        )
      }
    </ResultPanel>
  )
}
