import type { ReactNode } from 'react'
import { Icon, type SymbolName } from './primitives.tsx'
import {
  BackupScene,
  Bars,
  ConnectMark,
  CrawlScene,
  Curve,
  Door,
  Face,
  Mails,
  mild,
  ModeScene,
  rise,
  SuggestScene,
  wave,
  WorkerScene,
  type LegalPage,
  type PictureModule,
  type PictureWord,
  type PictureWords,
} from './setup-scenes.tsx'

// The window on the right. From page to page the terminal turns into the own installation.
export type PictureApp = {
  words: PictureWords
  // The address people open.
  host: string
  // What is known so far. Whatever is missing stays an empty place.
  name: string
  site: string
  modules: readonly PictureModule[]
}
function Window({
  kind,
  title,
  icon = 'globe',
  children,
}: {
  kind: string
  title: string
  icon?: SymbolName
  children: ReactNode
}) {
  return (
    <div className={'sw-win ' + kind}>
      <div className="sw-top">
        <Icon name={icon} />
        <span>{title}</span>
      </div>
      <div className="sw-in">{children}</div>
    </div>
  )
}

// The real lines of the installer. They are English in every language.
// Shows where the code stands. Until one is typed an example takes its place.
export function TerminalPicture({ code, wrong }: { code: string; wrong: boolean }) {
  return (
    <Window kind="sw-term" title="Terminal" icon="panel">
      <p>
        <b>$</b> node deploy/start.mjs
      </p>
      <p className="dim">Starting services</p>
      <p className="dim">
        Open http://127.0.0.1:3100 and enter
        <br />
        the one-time setup code (15 minutes).
      </p>
      <p className={'sw-hit' + (wrong ? ' bad' : '')}>
        <span>{code || 'q7Vt2mXc_9LrKd4WzN8sPbYf-3HgTe6A'}</span>
      </p>
    </Window>
  )
}

// Every entry belongs to a module or is always there.
const entries: { group?: PictureWord; items: [SymbolName, PictureWord, PictureModule?][] }[] = [
  {
    items: [
      ['home', 'overview'],
      ['jobs', 'action'],
    ],
  },
  {
    group: 'research',
    items: [
      ['dashboard', 'domain', 'competition'],
      ['search', 'keywords', 'keywords'],
      ['bookmark', 'library', 'keywords'],
      ['globe', 'competition', 'competition'],
      ['link', 'backlinks', 'backlinks'],
    ],
  },
  {
    group: 'measuring',
    items: [
      ['trend', 'rankings', 'keywords'],
      ['target', 'local', 'keywords'],
      ['bot', 'visibility', 'visibility'],
    ],
  },
  {
    group: 'thisSite',
    items: [
      ['audit', 'audit'],
      ['pages', 'content', 'content'],
      ['chart', 'reports', 'reports'],
      ['book', 'knowledge', 'knowledge'],
    ],
  },
]
function App({
  app,
  view,
  title,
  active,
  lit,
  quiet = false,
  children,
}: {
  app: PictureApp
  // Changes when the page inside the window does.
  view: string
  title: string
  active?: PictureWord
  // The module that was just switched.
  lit?: PictureModule | undefined
  quiet?: boolean
  children: ReactNode
}) {
  const { words, modules, name, site } = app
  const has = (module?: PictureModule) => !module || modules.includes(module)
  return (
    <Window kind={'sw-app' + (quiet ? ' sw-quiet' : '')} title={app.host}>
      <aside>
        <span className="sw-brand">
          <span className="brand-mark" />
          Crawl Foundry
        </span>
        <span className="sw-org">
          <b className={'sp-fav' + (site ? '' : ' nil')}>{site[0]?.toUpperCase()}</b>
          <span>{site || words.yourSite}</span>
        </span>
        <div className="sw-navs">
          {entries.map(({ group, items }) => (
            <div
              key={group ?? 'top'}
              className="sw-group"
              data-off={!items.some(([, , module]) => has(module)) || undefined}
            >
              {group && <small>{words[group]}</small>}
              {items.map(([icon, word, module]) => (
                <span
                  key={word}
                  className={
                    'sw-nav' + (word === active ? ' on' : '') + (module && module === lit ? ' lit' : '')
                  }
                  data-off={!has(module) || undefined}
                >
                  <Icon name={icon} />
                  <span>{quiet ? <i>{words[word]}</i> : words[word]}</span>
                </span>
              ))}
            </div>
          ))}
        </div>
        <span className={'sw-me' + (name ? ' in' : '')}>
          <Face letter={name[0]?.toUpperCase() ?? ''} tone="a" />
          <span>
            <b>{name || words.yourName}</b>
            <small>{words.operator}</small>
          </span>
        </span>
      </aside>
      <div key={view} className="sw-main">
        <p className="sw-head">{title}</p>
        {children}
      </div>
    </Window>
  )
}

function Lines() {
  return (
    <span className="sw-lines">
      {[88, 64, 76].map((share) => (
        <span key={share}>
          <Share width={share * 0.45} />
          <Share width={share * 0.5} strong />
        </span>
      ))}
    </span>
  )
}
function Share({ width, strong = false }: { width: number; strong?: boolean }) {
  return <u className={strong ? 'a' : undefined} style={{ width: width + '%' }} />
}
type Art =
  'searches' | 'visits' | 'lines' | 'links' | 'bing' | 'audit' | 'texts' | 'speed' | 'agents' | 'mails'
function PanelArt({ art, mails }: { art: Art; mails: readonly string[] }) {
  switch (art) {
    case 'searches':
      return <Curve points={rise} tone="search-clicks" />
    case 'visits':
      return <Curve points={wave} tone="visitors" />
    case 'links':
      return <Curve points={mild} tone="backlinks" />
    case 'bing':
      return <Curve points={mild} tone="rankings" />
    case 'lines':
      return <Lines />
    case 'audit':
      return <Bars widths={[90, 70, 40]} />
    case 'texts':
      return <Bars widths={[92, 78, 84]} />
    case 'speed':
      return <Bars widths={[74, 48, 62]} />
    case 'agents':
      return <Bars widths={[88, 72, 80, 46]} />
    case 'mails':
      return <Mails lines={mails} />
  }
}
// What is still missing stays as an empty place and fills once its source is there.
export type PicturePanel = {
  label: string
  icon: SymbolName
  art: Art
  state?: 'ready' | 'missing' | 'lit' | undefined
  mails?: readonly string[]
}
function Panels({ panels, words }: { panels: readonly PicturePanel[]; words: PictureWords }) {
  return (
    <div className="sw-cols">
      {panels.map(({ label, icon, art, state, mails = [] }) => (
        <section
          key={label}
          className={'sw-panel' + (state === 'missing' ? ' miss' : state === 'lit' ? ' lit' : '')}
        >
          <header>
            {state !== 'ready' && <Icon name={icon} />}
            <strong>{label}</strong>
            {state === 'ready' && (
              <b className="sw-ok">
                <Icon name="check" />
              </b>
            )}
          </header>
          {state === 'missing' && <p className="sw-none">{words.missing}</p>}
          <PanelArt art={art} mails={mails} />
        </section>
      ))}
    </div>
  )
}

export function AccountPicture({ app }: { app: PictureApp }) {
  const { words, name } = app
  return (
    <App app={app} view="account" title={[words.hello, name.split(' ')[0]].join(' ').trim()} quiet>
      <div className="sw-cols one">
        <section className="sw-panel">
          <header>
            <Icon name="home" />
            <strong>{words.yourSites}</strong>
          </header>
          <Bars widths={[82, 64, 73]} />
        </section>
        <section className="sw-panel">
          <header>
            <Icon name="jobs" />
            <strong>{words.allJobs}</strong>
          </header>
          <Bars widths={[58, 77]} />
        </section>
      </div>
    </App>
  )
}
export function ModePicture({ app, mode }: { app: PictureApp; mode: 'team' | 'agency' | 'platform' }) {
  return (
    <App app={app} view={mode} title={app.words.dashboard} quiet>
      <div className="sw-scene">
        <ModeScene mode={mode} words={app.words} />
      </div>
    </App>
  )
}
export function ModulesPicture({ app, lit }: { app: PictureApp; lit?: PictureModule | undefined }) {
  const { words, modules } = app
  const all: (PicturePanel & { module?: PictureModule })[] = [
    { module: 'googleSearch', label: words.googleSearch, icon: 'trend', art: 'searches' },
    { module: 'monitoring', label: words.visitors, icon: 'activity', art: 'visits' },
    { module: 'keywords', label: words.rankings, icon: 'trend', art: 'lines' },
    { module: 'visibility', label: words.visibility, icon: 'bot', art: 'lines' },
    { label: words.audit, icon: 'audit', art: 'audit' },
    { module: 'backlinks', label: words.backlinks, icon: 'link', art: 'links' },
  ]
  return (
    <App app={app} view="modules" title={words.overview} active="overview" lit={lit}>
      <Panels
        words={words}
        panels={all
          .filter(({ module }) => !module || modules.includes(module))
          .map(({ module, ...panel }) => ({
            ...panel,
            state: module && module === lit ? 'lit' : undefined,
          }))}
      />
    </App>
  )
}
export function AccessPicture({
  app: { words, host },
  access,
}: {
  app: PictureApp
  access: 'closed' | 'code' | 'approval'
}) {
  return (
    <Window kind="sw-doorway" title={host}>
      <span className="brand-mark" />
      <div key={access} className="sw-door">
        <Door access={access} words={words} />
      </div>
      <p className="sw-who">
        <Face letter="L" tone="b" />
        <span>
          <b>lena@kunde.example</b>
          <small>{words.uninvited}</small>
        </span>
      </p>
    </Window>
  )
}
export function LegalPicture({
  app: { words, host },
  links,
}: {
  app: PictureApp
  links: readonly { id: LegalPage; label: string; on: boolean }[]
}) {
  return (
    <Window kind="sw-doorway" title={host}>
      <span className="brand-mark" />
      <div className="sw-door">
        <div className="sp-door">
          <div className="sp-panel">
            <strong>{words.createAccount}</strong>
            <span className="sp-in">{words.mail}</span>
            <span className="sp-in">{words.password}</span>
            <span className="sp-key">{words.next}</span>
          </div>
        </div>
      </div>
      <p className="sw-legal">
        {links.map((link) => (
          <span key={link.id} className={link.on ? 'on' : undefined}>
            {link.label}
          </span>
        ))}
      </p>
    </Window>
  )
}
export type PictureService = 'ok' | 'off' | 'bad'
export function ServicesPicture({
  words,
  crawls,
  suggestions,
  backup,
  worker,
}: {
  words: PictureWords
  crawls: PictureService
  suggestions: PictureService
  // Missing while the installation does not report it.
  backup?: PictureService | undefined
  worker: PictureService
}) {
  const units: { label: string; state: PictureService; scene: ReactNode }[] = [
    { label: words.crawls, state: crawls, scene: <CrawlScene /> },
    {
      label: words.suggestions,
      state: suggestions,
      scene: <SuggestScene on={suggestions !== 'off'} />,
    },
    ...(backup ? [{ label: words.backup, state: backup, scene: <BackupScene /> }] : []),
    { label: words.worker, state: worker, scene: <WorkerScene /> },
  ]
  return (
    <Window kind="sw-server" title={words.server} icon="monitor">
      <div className="sw-box">
        {units.map(({ label, state, scene }) => (
          <section key={label} className={'sw-unit ' + state}>
            <header>
              <i />
              <strong>{label}</strong>
            </header>
            {scene}
          </section>
        ))}
      </div>
      <div className="sw-out">
        <span className={'sw-far' + (suggestions === 'off' ? '' : ' on')}>
          <Icon name="search" />
          Google
          <small>{suggestions === 'off' ? words.nothing : words.onlyTerm}</small>
        </span>
        <span className="sw-far">
          <Icon name="layers" />
          {words.secondPlace}
          <small>{words.secondText}</small>
        </span>
      </div>
    </Window>
  )
}
// Above where it comes from, below what lives on it.
export type PictureFeed = {
  label: string
  text: string
  on: boolean
  // Without a symbol it comes from Connect.
  icon?: SymbolName | undefined
}
export function SourcesPicture({
  app,
  feeds,
  panels,
}: {
  app: PictureApp
  feeds: readonly PictureFeed[]
  panels: readonly PicturePanel[]
}) {
  return (
    <App app={app} view="sources" title={app.words.overview} active="overview">
      <div className={'sw-feeds n' + feeds.length}>
        {feeds.map(({ label, text, on, icon }) => (
          <span
            key={label}
            className={'sw-feed' + (on ? ' on' : '') + (feeds.length === 1 ? ' wide' : '')}
          >
            {icon ? (
              <i className="sw-fi">
                <Icon name={icon} />
              </i>
            ) : (
              <ConnectMark />
            )}
            <span>
              <b>{label}</b>
              <small>{text}</small>
            </span>
          </span>
        ))}
      </div>
      <Panels panels={panels} words={app.words} />
    </App>
  )
}
export function OwnPicture({ app, panels }: { app: PictureApp; panels: readonly PicturePanel[] }) {
  return (
    <App app={app} view="providers" title={app.words.overview} active="overview">
      <Panels panels={panels} words={app.words} />
    </App>
  )
}
// The first email somebody receives: the code for the account.
export function LetterPicture({
  sender,
  words,
}: {
  // The own mail server. Without it the letter comes through Connect.
  sender: string | undefined
  words: {
    via: string
    title: string
    text: string
    asked: string
    block: string | undefined
    ignore: string
  }
}) {
  return (
    <div className="sl">
      <div className="sl-page back" />
      <div className="sl-page">
        <header>
          <span className="sl-from">
            {sender ? <Icon name="mail" /> : <span className="brand-mark" />}
          </span>
          <div>
            <strong>{sender ?? 'Crawl Foundry'}</strong>
            <small>{words.via}</small>
          </div>
          <time>17:42</time>
        </header>
        <h3>{words.title}</h3>
        <p>{words.text}</p>
        <b className="sl-code">482 913</b>
        <footer>
          {words.asked} {words.block ? <u>{words.block}</u> : words.ignore}
        </footer>
      </div>
    </div>
  )
}
export function PaymentsPicture({ app, seller }: { app: PictureApp; seller: string }) {
  const { words } = app
  return (
    <App app={app} view="payments" title={words.balance}>
      <div className="sw-scene">
        <div className="sp-sheet">
          <strong className="sp-sheet-title">{words.topUp}</strong>
          <div className="sp-amounts">
            <span>20&nbsp;€</span>
            <span className="on">50&nbsp;€</span>
            <span>100&nbsp;€</span>
          </div>
          <div className="sp-pay">
            <span>{words.net}</span>
            <b>{words.checkout}</b>
          </div>
        </div>
        <div className="sp-sheet sp-bill">
          <small>{words.invoiceFrom}</small>
          <strong>{seller}</strong>
          <Bars widths={[88, 60]} />
        </div>
      </div>
    </App>
  )
}
export function WebsitePicture({
  app,
  sample,
  waits = false,
  blocked = false,
}: {
  app: PictureApp
  sample: string
  // The website stands, its audit has not started.
  waits?: boolean
  blocked?: boolean
}) {
  return (
    <App app={app} view="website" title={app.words.audit} active="audit">
      <div className={'sw-scan' + (app.site && !blocked ? (waits ? ' waits' : ' on') : '')}>
        <strong>{app.site || sample}</strong>
        {!blocked && (
          <span className="sw-prog">
            <i />
          </span>
        )}
        <CrawlScene />
      </div>
    </App>
  )
}
