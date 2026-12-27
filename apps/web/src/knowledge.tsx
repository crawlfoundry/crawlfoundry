import { useEffect, useState, type ReactNode } from 'react'
import { DocumentId, type Stored } from '@crawlfoundry/contracts/documents'
import type { StatementArea } from '@crawlfoundry/contracts/website-knowledge'
import {
  Badge,
  Button,
  Dialog,
  HeadRoom,
  Notice,
  PageHeader,
  Panel,
  Select,
  type HeaderTabs,
} from '@crawlfoundry/ui'
import { AgentProblem } from './agents-dialogs.tsx'
import { displayDate, usePage } from './context.ts'
import { RemoveDocument, useDocument, useDocuments, useSave } from './documents.tsx'
import { useCommand } from './evidence.tsx'
import { ResultPanel } from './feature-state.tsx'
import { AnalysisWindow } from './knowledge-analysis.tsx'
import { areas, useKnowledgeRoute } from './knowledge-brief-api.ts'
import { StatementForm } from './knowledge-brief-parts.tsx'
import { areaView } from './knowledge-brief-view.ts'
import { KnowledgeBrief } from './knowledge-brief.tsx'
import { type NoteEntry } from './knowledge-data.ts'
import { Review, useToday } from './knowledge-entries.tsx'
import { KnowledgeEditor, type Editing } from './knowledge-editor.tsx'
import { category, scopeLabel, status, validity } from './knowledge-index.ts'
import { KnowledgeLibrary, libraryViews } from './knowledge-library.tsx'
import { useSiteOptions } from './site-options.ts'

const isNote = (record: Stored): record is NoteEntry => record.body.kind === 'note'

type Edit = (target: Editing) => void
function Details({
  entry,
  manage,
  edit,
  back,
}: {
  entry: NoteEntry
  manage: boolean
  edit: Edit
  back: () => void
}) {
  const { t, locale, site } = usePage()
  const { body } = entry
  const { save, pending, problem, retryable } = useSave()
  const day = useToday()
  const ready = status(body, day) === 'ready'
  const editable = site.canStart
  useEffect(() => {
    document.querySelector<HTMLElement>('main h1')?.focus()
  }, [])
  return (
    <>
      <PageHeader
        title={
          <bdi
            title={
              t('knUpdated', { date: displayDate(entry.updatedAt, locale) }) +
              ' · ' +
              t('docVersion', { number: entry.version + 1 })
            }
          >
            {entry.title}
          </bdi>
        }
        actions={
          <>
            {editable && manage && <RemoveDocument record={entry} done={back} />}
            {editable && (
              <Button
                variant="primary"
                icon="edit"
                disabled={pending || retryable}
                onClick={() => edit({ previous: entry })}
              >
                {t('docEdit')}
              </Button>
            )}
          </>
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
  const { t, site, go, search } = usePage()
  const query = useDocument('note', id)
  const back = () =>
    go('/wissen', {
      site: site.workspaceId,
      status: search.status,
      page: search.page,
      filter: search.filter,
    })
  return (
    <div className="stack">
      <div>
        <Button variant="link" icon="left" onClick={back}>
          {t('knBack')}
        </Button>
      </div>
      <ResultPanel query={query}>
        {(entry) =>
          entry.workspaceId === site.workspaceId && isNote(entry) ? (
            <Details manage={manage} edit={edit} entry={entry} back={back} />
          ) : (
            <Notice title={t('notAvailable')} alert />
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

function Notes({ manage, edit, head }: { manage: boolean; edit: Edit; head: ReactNode }) {
  const { search, site, t } = usePage()
  const profiles = useDocuments('profile')
  const id = search.entry?.toLowerCase()
  return (
    <ResultPanel query={profiles} head={!id && head}>
      {({ items, workspaceId }) =>
        workspaceId !== site.workspaceId ||
        items.some((item) => item.kind !== 'profile' || item.workspaceId !== site.workspaceId) ? (
          <Notice title={t('notAvailable')} alert />
        ) : !id ? (
          <KnowledgeLibrary edit={edit} head={head} profile={items[0]} />
        ) : items[0]?.id === id ? (
          <ToCompany />
        ) : (
          <Read id={id} manage={manage} edit={edit} />
        )
      }
    </ResultPanel>
  )
}

// The first statement before there is a page to write it on.
function EnterWindow({ close }: { close: () => void }) {
  const { t } = usePage()
  const { add, refresh } = useKnowledgeRoute()
  const command = useCommand('knowledge-statement')
  const [area, choose] = useState<StatementArea>('offer')
  const [id] = useState(() => DocumentId.parse(crypto.randomUUID()))
  return (
    <Dialog title={t('kxAddStatement')} closeLabel={t('close')} close={() => !command.busy && close()}>
      <div className="stack compact">
        <Select<StatementArea>
          label={t('kxArea')}
          value={area}
          options={areas.map((value) => ({ value, label: t(areaView[value].name) }))}
          change={choose}
        />
        <StatementForm
          label={t('kxNoteText')}
          hint={t(areaView[area].hint)}
          busy={command.busy}
          main
          cancel={close}
          save={(text) =>
            command.run(async () => {
              await add({ id, area, text })
              await refresh()
            }, close)
          }
        />
        <AgentProblem error={command.error} />
      </div>
    </Dialog>
  )
}

export function Knowledge() {
  const { t, site, search, go, href } = usePage()
  const options = useSiteOptions()
  // An address of its own for a new note, so other pages can lead there.
  const fresh = search.entry === 'new'
  const [editing, edit] = useState<Editing | undefined>(fresh ? {} : undefined)
  const [open, show] = useState<'analysis' | 'statement'>()
  const close = () => show(undefined)
  if (editing && site.canStart)
    return (
      <KnowledgeEditor
        target={editing}
        close={() => {
          edit(undefined)
          if (fresh) go('/wissen', { site: site.workspaceId, status: 'note' }, true)
        }}
      />
    )
  const target = (tab: 'company' | 'notes') => ({
    site: site.workspaceId,
    ...(tab === 'notes' && { status: 'note' }),
  })
  const proposal = search.entry === 'proposal'
  const company = !libraryViews.some((view) => view === search.status) && (!search.entry || proposal)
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
  const head = ({ empty = false, busy = false } = {}) => (
    <PageHeader
      title={t('knTitle')}
      tabs={tabs}
      actions={
        site.canStart && (
          <>
            <Button
              variant="ghost"
              icon="document"
              className="icon-only"
              title={t('kxAddNote')}
              aria-label={t('kxAddNote')}
              onClick={() => edit({})}
            />
            {options.data?.canBuy !== false && (
              <HeadRoom on={!!options.data && !empty}>
                <Button
                  icon="book"
                  disabled={busy}
                  title={busy ? t('kxRuns') : undefined}
                  onClick={() => show('analysis')}
                >
                  {t('kxAnalyse')}
                </Button>
              </HeadRoom>
            )}
          </>
        )
      }
    />
  )
  return (
    <>
      <ResultPanel query={options} head={head()}>
        {({ canManage, canBuy }) =>
          company ? (
            <KnowledgeBrief
              canManage={canManage}
              canBuy={canBuy}
              head={head}
              analyse={() => show('analysis')}
              enter={() => show('statement')}
              asked={proposal}
            />
          ) : (
            <Notes manage={canManage} edit={edit} head={head()} />
          )
        }
      </ResultPanel>
      {open === 'analysis' && (
        <AnalysisWindow
          close={close}
          started={() => {
            close()
            if (!company) go('/wissen', target('company'))
          }}
        />
      )}
      {open === 'statement' && <EnterWindow close={close} />}
    </>
  )
}
