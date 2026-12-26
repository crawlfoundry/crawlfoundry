import { useEffect, useState } from 'react'
import { type Stored } from '@crawlfoundry/contracts/documents'
import { Badge, Button, PageHeader, Notice, Panel } from '@crawlfoundry/ui'
import { displayDate, usePage } from './context.ts'
import { RemoveDocument, useDocument, useDocuments, useSave } from './documents.tsx'
import { ResultPanel } from './feature-state.tsx'
import { useSiteOptions } from './site-options.ts'
import { type Entry } from './knowledge-data.ts'
import type { Company } from './company-profile-api.ts'
import { CompanyDialog } from './company-profile.tsx'
import { KnowledgeEditor, type Editing } from './knowledge-editor.tsx'
import { KnowledgeLibrary } from './knowledge-library.tsx'
import { category, scopeLabel, status, validity } from './knowledge-index.ts'
import { Review, useToday } from './knowledge-entries.tsx'

function isEntry(record: Stored): record is Entry {
  return record.body.kind === 'profile' || record.body.kind === 'note'
}

type Actions = { manage: boolean; edit: (target: Editing) => void }
type Library = Pick<Actions, 'edit'> & { review: (company: Company) => void }
function Details({ entry, manage, edit, back }: Actions & { entry: Entry; back: () => void }) {
  const { t, locale, site } = usePage()
  const { body } = entry
  const { save, pending, problem, retryable } = useSave()
  const day = useToday()
  const ready = body.kind === 'profile' || status(body, day) === 'ready'
  const profile = body.kind === 'profile'
  const editable = site.canStart && (!profile || manage)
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
            {site.canStart && manage && <RemoveDocument record={entry} done={back} />}
            {editable && (
              <Button
                variant="primary"
                icon="edit"
                disabled={pending || retryable}
                onClick={() => edit({ kind: body.kind, previous: entry })}
              >
                {t('docEdit')}
              </Button>
            )}
          </>
        }
      />
      <Panel
        className="kn-detail"
        title={body.kind === 'profile' ? t('knProfile') : t(category(body))}
        tools={
          body.kind === 'note' && (
            <div className="feature-row">
              {!ready && status(body, day) !== 'open' && (
                <Badge tone={body.reviewed ? 'teal' : 'neutral'}>
                  {t(body.reviewed ? 'knReviewed' : 'knOpen')}
                </Badge>
              )}
              <Review note={body} day={day} />
            </div>
          )
        }
      >
        {body.kind === 'profile' ? (
          <dl className="kn-fields">
            <div>
              <dt>{t('knBrand')}</dt>
              <dd>{body.brand}</dd>
            </div>
            <div>
              <dt>{t('knAudience')}</dt>
              <dd>{body.audience}</dd>
            </div>
            <div>
              <dt>{t('knOffer')}</dt>
              <dd>{body.offer}</dd>
            </div>
            {body.tone && (
              <div>
                <dt>{t('knTone')}</dt>
                <dd>{body.tone}</dd>
              </div>
            )}
          </dl>
        ) : (
          <>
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
          </>
        )}
        <div className="feature-row split kn-status">
          <span className="sub">{t(ready ? 'knAvailableHint' : 'knUnavailableHint')}</span>
          {editable && body.kind === 'note' && (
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
      {!editable && <p className="sub">{t(site.canStart ? 'knProfileRestricted' : 'readOnly')}</p>}
    </>
  )
}

function Read({ id, profile, ...actions }: Actions & { id: string; profile: boolean }) {
  const { t, site, go, search } = usePage()
  const query = useDocument(profile ? 'profile' : 'note', id)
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
          entry.workspaceId === site.workspaceId && isEntry(entry) ? (
            <Details {...actions} entry={entry} back={back} />
          ) : (
            <Notice title={t('notAvailable')} alert />
          )
        }
      </ResultPanel>
    </div>
  )
}

function Entries({ edit, review }: Library) {
  const { search, site, t } = usePage()
  const options = useSiteOptions()
  const profiles = useDocuments('profile')
  const id = search.entry?.toLowerCase()
  // The list keeps its head while the options and the profile load.
  const head = id === undefined && <PageHeader title={t('knTitle')} />
  return (
    <ResultPanel query={options} head={head}>
      {({ canManage }) => (
        <ResultPanel query={profiles} head={head}>
          {({ items, workspaceId }) =>
            workspaceId !== site.workspaceId ||
            items.some(
              (profile) => profile.kind !== 'profile' || profile.workspaceId !== site.workspaceId,
            ) ? (
              <Notice title={t('notAvailable')} alert />
            ) : id === undefined ? (
              <KnowledgeLibrary edit={edit} review={review} manage={canManage} profile={items[0]} />
            ) : (
              <Read edit={edit} manage={canManage} id={id} profile={items[0]?.id === id} />
            )
          }
        </ResultPanel>
      )}
    </ResultPanel>
  )
}

export function Knowledge() {
  const { site } = usePage()
  const [editing, edit] = useState<Editing>()
  const [company, review] = useState<Company>()
  if (editing && site.canStart) return <KnowledgeEditor target={editing} close={() => edit(undefined)} />
  return (
    <>
      <Entries edit={edit} review={review} />
      {company && (
        <CompanyDialog company={company} close={() => review(undefined)} start={() => undefined} />
      )}
    </>
  )
}
