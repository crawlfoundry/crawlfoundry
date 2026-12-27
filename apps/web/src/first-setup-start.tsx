import '@crawlfoundry/ui/setup-board.css'
import { useState } from 'react'
import type { Organization } from '@crawlfoundry/contracts/organization'
import { RegistrationLinks } from '@crawlfoundry/contracts/session'
import { Button, Segments, Notice } from '@crawlfoundry/ui'
import {
  LegalPicture,
  SetupField,
  SetupForm,
  SetupFrame,
  SetupHint,
  SetupLinks,
  SetupSplit,
  WebsitePicture,
} from '@crawlfoundry/ui/setup'
import { SetupBoard } from '@crawlfoundry/ui/setup-board'
import { errorLabel } from './api.ts'
import { useSessionPage } from './context.ts'
import { foundDomain } from './domain-input.ts'
import {
  AccountLanguages,
  Stage,
  Unread,
  useFlow,
  useKept,
  usePictureApp,
} from './first-setup-stage.tsx'
import { useTiles } from './first-setup-tiles.ts'
import { addFirst, isCovered, isFree, NotStarted, startAudit, useOffer } from './first-site.ts'
import type { Label } from './messages.ts'
import { administered } from './new-site.tsx'
import { ended, wayOf, wayParts } from './setup-progress.ts'

export const legalPages = [
  { id: 'imprint', label: 'fsImprint' },
  { id: 'privacy', label: 'fsPrivacy' },
  { id: 'terms', label: 'fsTerms' },
] as const satisfies { id: keyof RegistrationLinks; label: Label }[]
type Texts = Record<(typeof legalPages)[number]['id'], string>
// Whoever leaves the beginning out means a safe address. null: nothing. undefined: no address.
const linkOf = (text: string) => {
  const value = text.trim()
  if (!value) return null
  const address = /^[a-z]+:/i.test(value) ? value : 'https://' + value
  const link = RegistrationLinks.shape.terms.safeParse(address).data
  return link && URL.parse(link)?.hostname.includes('.') ? link : undefined
}

export function LegalPage() {
  const { t } = useSessionPage()
  const { setup } = useFlow()
  const app = usePictureApp()
  const { registration: query } = setup
  const stored = query.data?.links
  const [texts, write, touched] = useKept<Texts>('links', {
    imprint: stored?.imprint ?? '',
    privacy: stored?.privacy ?? '',
    terms: stored?.terms ?? '',
  })
  const [asked, ask] = useState(false)
  const links = {
    imprint: linkOf(texts.imprint),
    privacy: linkOf(texts.privacy),
    terms: linkOf(texts.terms),
  }
  const parsed = RegistrationLinks.safeParse(links)
  const valid = parsed.success && legalPages.every(({ id }) => links[id] !== undefined)
  return (
    <Stage
      title={t('fsLegalTitle')}
      why={t('fsLegalWhy')}
      picture={
        <LegalPicture
          app={app}
          links={legalPages.map(({ id, label }) => ({ id, label: t(label), on: !!links[id] }))}
        />
      }
      set={Object.values(links).some(Boolean)}
      touched={touched}
      valid={valid || !touched}
      complain={() => ask(true)}
      save={touched && valid ? () => setup.link(parsed.data) : undefined}
    >
      {query.data ? (
        <SetupForm>
          {legalPages.map(({ id, label }) => {
            const wrong = asked && links[id] === undefined
            return (
              <SetupField
                key={id}
                label={t(label)}
                type="text"
                mode="url"
                placeholder="https://"
                complete="off"
                limit={508}
                value={texts[id]}
                change={(value) => write({ ...texts, [id]: value })}
                wrong={wrong}
                note={wrong ? t('fsLinkWrong') : ''}
              />
            )
          })}
        </SetupForm>
      ) : (
        <Unread query={query} />
      )}
    </Stage>
  )
}

// The first website and its audit. Both are optional, and both can happen later.
export function WebsitePage() {
  const page = useSessionPage()
  const { t, data } = page
  const [org] = administered(page)
  // The website is there before its audit has started, and the page waits for both.
  const [adding, setAdding] = useState(false)
  const [stopped, stop] = useState<Label>()
  // An address nobody can reach never starts, every other reason passes.
  const blocked = stopped === 'osUnreachable'
  const waits = !!stopped && !blocked
  const app = usePictureApp()
  const site = data.sites[0]
  if (org && (!site || adding)) return <AddSite org={org} setAdding={setAdding} stop={stop} />
  return (
    <Stage
      title={t(stopped ? 'osAdded' : 'fsSiteTitle')}
      why={t(stopped ?? (site ? 'fsSiteAdded' : 'fsNoSite'))}
      picture={<WebsitePicture app={app} sample={t('fsDomainNone')} waits={waits} blocked={blocked} />}
      set={!!site}
    >
      {site && (
        <SetupLinks
          rows={[
            {
              id: site.workspaceId,
              icon: 'globe',
              label: site.domain,
              text: t('fsSiteAdded'),
              on: true,
              action: (
                <Button
                  variant="ghost"
                  aria-label={site.domain + ': ' + t('gdView')}
                  onClick={() => page.openSite(site)}
                >
                  {t('gdView')}
                </Button>
              ),
            },
          ]}
        />
      )}
      {waits && <SetupHint icon="clock" wait text={t('osNotStarted')} />}
      {stopped === 'osCrawlerOff' && data.directory?.operator && (
        <SetupHint
          icon="info"
          text={
            <>
              {t('osCrawlerOn')} <code>node dist/cf.mjs crawler --enable</code>
            </>
          }
        />
      )}
    </Stage>
  )
}

function AddSite({
  org,
  setAdding,
  stop,
}: {
  org: Organization
  setAdding: (adding: boolean) => void
  stop: (reason: Label) => void
}) {
  const page = useSessionPage()
  const { t } = page
  const app = usePictureApp()
  const query = useOffer(page, org)
  const offer = query.data
  const [text, write, touched] = useKept('site', '')
  const [whose, choose] = useKept<'mine' | 'client'>('whose', 'mine')
  const [client, name] = useKept('client', '')
  const [asked, ask] = useState(false)
  const [key] = useState(() => crypto.randomUUID())
  const domain = foundDomain(text)
  const wrong = asked && !!text.trim() && !domain
  const nameless = whose === 'client' && !client.trim()
  const starts = !!offer && isFree(offer) && isCovered(offer)
  async function add(host: string) {
    setAdding(true)
    let workspaceId: string
    try {
      workspaceId = await addFirst(page, org, host, whose === 'client' ? client : undefined)
    } catch (error) {
      setAdding(false)
      throw error
    }
    if (!offer || !starts) return
    try {
      await startAudit(page.data.identity.session, workspaceId, key, offer)
    } catch (error) {
      // The website stands, so the page says why its audit waits.
      stop(error instanceof NotStarted ? error.label : errorLabel(error))
      setAdding(false)
      throw error
    }
  }
  return (
    <Stage
      title={t('fsSiteTitle')}
      why={t(starts || query.isPending ? 'fsSiteWhy' : 'fsSiteWhyLater')}
      picture={<WebsitePicture app={{ ...app, site: domain ?? '' }} sample={t('fsDomainNone')} />}
      set={!!domain}
      valid={!text.trim() || (!!domain && !nameless)}
      complain={() => ask(true)}
      busy={!!domain && query.isPending}
      save={domain ? () => add(domain) : undefined}
      label={domain ? t(starts ? 'fsStart' : 'fsAddSite') : undefined}
    >
      <SetupForm>
        <SetupField
          label={t('fsDomain')}
          mode="url"
          placeholder={t('fsDomainNone')}
          complete="off"
          limit={254}
          value={text}
          change={write}
          wrong={wrong}
          note={t(wrong ? 'fsDomainWrong' : touched && domain ? 'fsDomainFine' : 'fsDomainNote')}
        />
        <SetupSplit label={t('fsWhose')}>
          <Segments
            label={t('fsWhose')}
            value={whose}
            options={[
              { value: 'mine', label: t('fsMine') },
              { value: 'client', label: t('fsOfClient') },
            ]}
            change={choose}
          />
        </SetupSplit>
        {whose === 'client' && (
          <SetupField
            label={t('clNewName')}
            complete="off"
            limit={120}
            value={client}
            change={name}
            wrong={asked && !!domain && nameless}
            note={asked && !!domain && nameless ? t('fsClientMissing') : ''}
          />
        )}
      </SetupForm>
    </Stage>
  )
}

// The end shows what applies. Every tile leads to its page and back here.
export function FinishPage() {
  const { t, data, go } = useSessionPage()
  const { progress, save, setup, open, wish } = useFlow()
  const way = wayOf('finish', progress.mode)
  const tiles = useTiles(setup, wish)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<Label>()
  const enter = () => {
    setBusy(true)
    setFailed(undefined)
    save(ended)
      .then(() => go('/dashboard'))
      .catch((error: unknown) => {
        setFailed(errorLabel(error))
        setBusy(false)
      })
  }
  const [name] = data.identity.name.trim().split(/\s+/)
  return (
    <SetupFrame
      page="finish"
      language={<AccountLanguages />}
      way={{ label: t('fsPage', { at: way.of, of: way.of }), parts: wayParts(t, way) }}
      title={name && !name.includes('@') ? t('fsFinish', { name }) : t('fsFinishNoName')}
      why={t('fsFinishWhy')}
      back={{ label: t('back'), run: () => open('website') }}
      main={{ label: t('fsEnter'), run: enter, primary: true, busy }}
    >
      <SetupBoard tiles={tiles} open={(id) => go('/einrichtung', { s: id, from: 'finish' })} />
      {failed && <Notice alert tone="red" title={t(failed)} />}
    </SetupFrame>
  )
}
