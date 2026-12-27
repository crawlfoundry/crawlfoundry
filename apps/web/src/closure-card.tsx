import './closure.css'
import { useState } from 'react'
import { canAdminister, canInvite, type Organization } from '@crawlfoundry/contracts/organization'
import { Button, Icon, Notice } from '@crawlfoundry/ui'
import {
  announce,
  closureApi,
  day,
  placeSearch,
  useAnnouncement,
  useClosures,
  type Announcement,
  type Target,
} from './closure-api.ts'
import { ClosureDialog, RestoreDialog, type Back } from './closure-dialogs.tsx'
import { usePage, useSessionPage, type Page } from './context.ts'
import { errorLabel, RequestError } from './api.ts'
import { SettingsSection } from './site-settings-form.tsx'
import { Toast } from './toast.tsx'
import { BinnedToast } from './trash-undo.tsx'

// The last card of a client or an organization, a website has its own (site-end-card.tsx).
// An archived one can only be deleted here, the notice above it offers the way back.
export function CloseCard({
  org,
  target,
  archived = false,
}: {
  org: Organization
  target: Target & { kind: 'customer' | 'organization' }
  archived?: boolean
}) {
  const { t, go } = useSessionPage()
  const [open, setOpen] = useState<'archive' | 'delete'>()
  const { kind } = target
  const whole = kind === 'organization'
  const removes = whole ? org.role === 'owner' : canAdminister(org)
  if (!removes && (whole || !canInvite(org) || archived)) return null
  return (
    <SettingsSection title={t('arcTitle')}>
      {!archived && (
        <div className="setting-item closure-row">
          <div className="cell-label">
            <strong>{t('arcCardArchive', { kind })}</strong>
            <span className="sub">{t('arcCardArchiveText')}</span>
          </div>
          <Button icon="folder" onClick={() => setOpen('archive')}>
            {t('arcDo')}
          </Button>
        </div>
      )}
      <div className="setting-item closure-row">
        <div className="cell-label">
          <strong>{t('arcCardDelete', { kind })}</strong>
          <span className="sub">
            {t(removes ? (whole ? 'arcCardDeleteAll' : 'arcCardDeleteText') : 'arcCardDeleteAsk')}
          </span>
        </div>
        {removes && (
          <Button className="closure-danger" icon="trash" onClick={() => setOpen('delete')}>
            {t('arcDelete')}
          </Button>
        )}
      </div>
      {open && (
        <ClosureDialog
          key={open}
          step={open}
          org={org}
          target={target}
          reachable={!archived}
          close={() => setOpen(undefined)}
          // An archived client has no page any more.
          after={() => {
            if (open === 'delete' || kind === 'customer') go('/dashboard')
          }}
        />
      )}
    </SettingsSection>
  )
}

// On every page of an archived website and in the settings of an archived organization.
export function ArchivedNotice({
  org,
  site,
}: {
  org: Organization
  site?: Pick<Page['site'], 'workspaceId' | 'domain'>
}) {
  const { t, locale, go, href } = useSessionPage()
  const [back, setBack] = useState<Back>()
  const items = useClosures(org).data?.items ?? []
  const own = items.find((item) =>
    site ? item.kind === 'site' && item.id === site.workspaceId : item.kind === 'organization',
  )
  const place = placeSearch(org.organizationId, 'archive')
  return (
    <div className="closure-read">
      <Notice
        icon="folder"
        title={own ? t('arcSince', { date: day(own.at, locale) }) : t('arcIsArchived')}
        description={t(site ? 'arcReadOnly' : 'arcReadOnlyTeam')}
        action={
          own ? (
            own.canRestore && (
              <Button
                onClick={() =>
                  setBack({
                    kind: own.kind,
                    id: own.id,
                    name: own.name,
                    state: own.state,
                    dueAt: own.dueAt,
                    sites: own.sites,
                  })
                }
              >
                {t('arcRestore')}
              </Button>
            )
          ) : (
            // It went along with its client or organization and comes back with it.
            <Button
              href={href('/org/einstellungen', place)}
              onClick={() => go('/org/einstellungen', place)}
            >
              {t('arcOpenArchive')}
            </Button>
          )
        }
      />
      {back && <RestoreDialog org={org} target={back} close={() => setBack(undefined)} />}
    </div>
  )
}

// While adding a website: its domain already lies in the archive or the trash.
export function ClosedHint({
  name,
  place,
  org,
  close,
}: {
  name: string
  place: 'archive' | 'trash'
  org: Organization | undefined
  close: () => void
}) {
  const { t, go } = useSessionPage()
  const trash = place === 'trash'
  return (
    <Notice
      tone="teal"
      icon="folder"
      title={t(trash ? 'arcInTrash' : 'arcInArchive', { name })}
      description={t('arcAddHint')}
      action={
        org && (
          <Button
            variant="primary"
            onClick={() => {
              close()
              go('/org/einstellungen', placeSearch(org.organizationId, place))
            }}
          >
            {t(trash ? 'arcOpenTrash' : 'arcOpenArchive')}
          </Button>
        )
      }
    />
  )
}

// The one place for short messages: after a step here, and after deleting anything inside a
// website or an organization.
export function ClosureToast() {
  const note = useAnnouncement()
  if (!note) return null
  return 'bin' in note ? (
    <BinnedToast key={JSON.stringify(note.bin.parts)} bin={note.bin} />
  ) : (
    <ClosureNote note={note} />
  )
}
// The confirmation after a step, with the way back and the way to the place.
function ClosureNote({ note }: { note: Extract<Announcement, { text: string }> }) {
  const { t, data, feed, go, href, search, openSite } = useSessionPage()
  const [busy, setBusy] = useState(false)
  const { org, undo, place, site, act } = note
  const arrived = data.sites.find((s) => s.workspaceId === site)
  const target = org && place ? placeSearch(org, place) : undefined
  const there = search.s === 'archive' && (search.ansicht === 'papierkorb') === (place === 'trash')
  async function restore({ kind, id, name }: Target) {
    setBusy(true)
    try {
      // An organization in the trash left the directory of the session.
      const team =
        data.directory?.organizations.find((o) => o.organizationId === org) ??
        (await closureApi.own()).organizations
          .filter((o) => o.id === org)
          .map((o) => ({ ...o, organizationId: o.id }))[0]
      if (!team) throw new RequestError('conflict')
      const result = await closureApi.change(data.identity.session, team, {
        action: 'restore',
        kind,
        target: id,
      })
      announce({ text: result.ok ? t('arcDoneRestore', { name }) : t('arcIssueClosed') })
      feed.refresh()
    } catch (error) {
      if (error instanceof RequestError && error.code === 'unauthorized') feed.fail(error)
      else announce({ text: t(errorLabel(error)) })
    } finally {
      setBusy(false)
    }
  }
  const follow = async (run: () => unknown) => {
    setBusy(true)
    try {
      const done = run()
      if (done instanceof Promise) await done
      else announce()
    } catch (error) {
      if (error instanceof RequestError && error.code === 'unauthorized') feed.fail(error)
      else announce({ text: t(errorLabel(error)) })
    } finally {
      setBusy(false)
    }
  }
  return (
    <Toast text={note.text}>
      {(undo ?? act ?? arrived ?? (target && !there)) && (
        <>
          {act && (
            <Button
              variant="link"
              disabled={busy}
              onClick={() => {
                follow(act.run).catch(feed.fail)
              }}
            >
              {act.text}
            </Button>
          )}
          {arrived && (
            <Button
              variant="link"
              href={href('/uebersicht', { site: arrived.workspaceId })}
              onClick={() => {
                announce()
                openSite(arrived)
              }}
            >
              {t('hoOpenSite')}
            </Button>
          )}
          {undo && (
            <Button
              variant="link"
              disabled={busy}
              onClick={() => {
                restore(undo).catch(feed.fail)
              }}
            >
              {t('arcUndo')}
            </Button>
          )}
          {target && !there && (
            <Button
              variant="link"
              href={href('/org/einstellungen', target)}
              onClick={() => {
                announce()
                go('/org/einstellungen', target)
              }}
            >
              {t(place === 'trash' ? 'arcOpenTrash' : 'arcOpenArchive')}
            </Button>
          )}
        </>
      )}
    </Toast>
  )
}

// For lists: the icon of what is not a website.
export const ClosureMark = ({ kind }: { kind: Target['kind'] }) => (
  <Icon name={kind === 'customer' ? 'user' : 'org'} />
)

// Above every page of an archived website.
export function ArchivedSite() {
  const { data, site } = usePage()
  const org = data.directory?.organizations.find((o) => o.organizationId === site.organizationId)
  return site.archived && org ? <ArchivedNotice org={org} site={site} /> : null
}
