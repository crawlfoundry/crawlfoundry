import { useState } from 'react'
import { Button, Dialog } from '@crawlfoundry/ui'
import { RequestError } from './api.ts'
import { sitePath } from '@crawlfoundry/contracts/content-signals'
import { displayDate, usePage } from './context.ts'
import { ResultPanel, useSiteQuery } from './feature-state.tsx'
import { useToday } from './knowledge-entries.tsx'
import { available, chamber, collectNotes, selectedEntries, validity } from './knowledge-index.ts'

// Only fetch the profile and note metadata on demand. A matching source URL
// identifies material to review, not proof of a claim on the page.
export function PageContext({ path }: { path: string }) {
  const { t, client, locale, site, openSite } = usePage()
  const day = useToday()
  const query = useSiteQuery(['content-knowledge', site.revision, day], async (signal) => {
    const [profiles, notes] = await Promise.all([
      client.browse({ kind: 'profile', page: 1 }, signal),
      collectNotes(
        site.workspaceId,
        (page) =>
          client.browse(
            {
              kind: 'note',
              page,
              knowledge: { chamber: 'client', state: 'ready' },
            },
            signal,
          ),
        1,
        true,
      ),
    ])
    const first = profiles.items[0]
    if (
      profiles.workspaceId !== site.workspaceId ||
      profiles.total !== profiles.items.length ||
      profiles.total > 1 ||
      (first && (first.kind !== 'profile' || first.workspaceId !== site.workspaceId))
    )
      throw new RequestError('proxy')
    const profile =
      first &&
      (await selectedEntries(site.workspaceId, [first], client.briefing, signal, notes.revision))[0]
    return { profile, notes: notes.items }
  })
  const open = (entry?: string) => openSite(site, '/wissen', { entry })
  return (
    <ResultPanel query={query}>
      {({ profile, notes }) => {
        const sources = notes.filter((row) => {
          const origin = row.note?.origin
          return (
            origin &&
            chamber(row) === 'client' &&
            available(row, day) &&
            sitePath(origin, site.domain, URL.canParse(origin) ? site.origin : undefined) === path
          )
        })
        return (
          <div className="stack ct-knowledge">
            <strong>
              <bdi>{path}</bdi>
            </strong>
            {profile?.body.kind === 'profile' ? (
              <section className="stack compact">
                <div className="feature-row split">
                  <Button variant="link" onClick={() => open(profile.id)}>
                    {profile.body.brand}
                  </Button>
                  <span className="sub">{displayDate(profile.updatedAt, locale)}</span>
                </div>
                <dl>
                  <dt>{t('knAudience')}</dt>
                  <dd>{profile.body.audience}</dd>
                  <dt>{t('knOffer')}</dt>
                  <dd>{profile.body.offer}</dd>
                </dl>
                <p>{t('ctAudienceCheck')}</p>
              </section>
            ) : (
              <p>{t('ctNoProfile')}</p>
            )}
            <section className="stack compact">
              <h3>
                {t('knSources')} · {sources.length}
              </h3>
              <p className="sub">{t('ctKnowledgeScope')}</p>
              {sources.map(
                (row) =>
                  row.note && (
                    <div key={row.id} className="ct-name">
                      <Button variant="link" onClick={() => open(row.id)}>
                        {row.title}
                      </Button>
                      <span className="sub">
                        <bdi>{row.note.origin}</bdi> · {validity(row.note, t, locale)}
                      </span>
                    </div>
                  ),
              )}
            </section>
            <div className="actions">
              <Button onClick={() => open()}>{t('knTitle')}</Button>
            </div>
          </div>
        )
      }}
    </ResultPanel>
  )
}

export function PageKnowledge({ path }: { path: string }) {
  const { t } = usePage()
  const [open, show] = useState(false)
  return (
    <>
      <Button onClick={() => show(true)}>{t('ctKnowledge')}</Button>
      {open && (
        <Dialog dismissible title={t('ctKnowledge')} close={() => show(false)} closeLabel={t('close')}>
          <PageContext path={path} />
        </Dialog>
      )}
    </>
  )
}
