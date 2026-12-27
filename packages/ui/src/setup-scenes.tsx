import type { CSSProperties, ReactNode } from 'react'
import { Icon, type SymbolName } from './primitives.tsx'

// Small drawings of the first setup, without figures and without logos of others. All sizes are in
// em: the same scene stands large beside a question and small on a tile.
export type PictureModule =
  | 'keywords'
  | 'competition'
  | 'backlinks'
  | 'visibility'
  | 'monitoring'
  | 'googleSearch'
  | 'content'
  | 'agents'
  | 'reports'
  | 'knowledge'
export type PictureWord =
  | 'hello'
  | 'yourName'
  | 'yourSite'
  | 'yourSites'
  | 'operator'
  | 'dashboard'
  | 'allJobs'
  | 'overview'
  | 'action'
  | 'research'
  | 'domain'
  | 'keywords'
  | 'library'
  | 'competition'
  | 'backlinks'
  | 'measuring'
  | 'rankings'
  | 'local'
  | 'visibility'
  | 'thisSite'
  | 'audit'
  | 'content'
  | 'reports'
  | 'knowledge'
  | 'googleSearch'
  | 'visitors'
  | 'ownSites'
  | 'clients'
  | 'report'
  | 'topUp'
  | 'checkout'
  | 'balance'
  | 'net'
  | 'invoiceFrom'
  | 'you'
  | 'confirmMail'
  | 'sixDigits'
  | 'next'
  | 'requestSent'
  | 'requestText'
  | 'invitedOnly'
  | 'invitedText'
  | 'uninvited'
  | 'createAccount'
  | 'mail'
  | 'password'
  | 'server'
  | 'crawls'
  | 'suggestions'
  | 'backup'
  | 'worker'
  | 'onlyTerm'
  | 'nothing'
  | 'secondPlace'
  | 'secondText'
  | 'missing'
  | 'auditDone'
  | 'reportDone'
export type PictureWords = Readonly<Record<PictureWord, string>>

export const rise = [18, 24, 21, 30, 34, 31, 42, 47, 44, 56, 60, 70, 76, 88]
export const wave = [40, 62, 58, 70, 66, 34, 38, 64, 76, 72, 84, 80, 48, 52, 82, 94]
export const mild = [30, 36, 33, 41, 45, 40, 48, 52, 50, 58, 55, 63, 66, 64]

const width = (percent: number): CSSProperties => ({ width: percent + '%' })
export function Bars({ widths }: { widths: readonly number[] }) {
  return (
    <span className="sp-bars">
      {widths.map((value, index) => (
        <u key={index} style={width(value)} />
      ))}
    </span>
  )
}
export function Curve({ points, tone }: { points: readonly number[]; tone: string }) {
  const color = tone === 'primary' ? 'var(--primary)' : `var(--viz-source-${tone})`
  const at = points
    .map(
      (y, index) => ((index / (points.length - 1)) * 200).toFixed(1) + ',' + (56 - y * 0.5).toFixed(1),
    )
    .join(' ')
  return (
    <svg className="sp-curve" viewBox="0 0 200 60" preserveAspectRatio="none">
      <polygon points={'0,60 ' + at + ' 200,60'} fill={color} opacity=".15" />
      <polyline
        points={at}
        fill="none"
        stroke={color}
        strokeWidth="2"
        vectorEffect="non-scaling-stroke"
        strokeLinejoin="round"
        strokeLinecap="round"
      />
    </svg>
  )
}
export function Face({ letter, tone }: { letter: string; tone: 'a' | 'b' | 'c' }) {
  return <i className={'sp-face ' + tone}>{letter}</i>
}
// Two emails that arrived.
export function Mails({ lines }: { lines: readonly string[] }) {
  return (
    <span className="sp-mails">
      {lines.map((line) => (
        <span key={line}>
          <Icon name="mail" />
          <b>{line}</b>
        </span>
      ))}
    </span>
  )
}

// What the installation is used for.
function Row({ letter, name, children }: { letter: string; name: string; children: ReactNode }) {
  return (
    <div className="sp-row">
      <b className="sp-fav">{letter}</b>
      <span className="sp-name">{name}</span>
      {children}
    </div>
  )
}
const clients = [
  ['V', 'Velo Nord', rise, 82],
  ['G', 'Garten Kern', mild, 46],
  ['P', 'Praxis Lohr', wave, 64],
] as const
export function ModeScene({
  mode,
  words,
}: {
  mode: 'team' | 'agency' | 'platform'
  words: PictureWords
}) {
  if (mode === 'team')
    return (
      <div className="sp-scene team">
        <div className="sp-panel main">
          <header>
            <strong>{words.ownSites}</strong>
            <span className="sp-faces">
              <Face letter="M" tone="a" />
              <Face letter="L" tone="b" />
              <Face letter="J" tone="c" />
            </span>
          </header>
          <Row letter="S" name="shop.example">
            <Curve points={rise} tone="primary" />
          </Row>
          <Row letter="B" name="blog.example">
            <Curve points={mild} tone="primary" />
          </Row>
          <Row letter="M" name="marke.example">
            <Curve points={wave} tone="primary" />
          </Row>
        </div>
      </div>
    )
  return (
    <div className="sp-scene">
      <div className="sp-panel main">
        <header>
          <strong>{words.clients}</strong>
        </header>
        {clients.map(([letter, name, points, funds]) => (
          <Row key={name} letter={letter} name={name}>
            {mode === 'agency' ? (
              <Curve points={points} tone="primary" />
            ) : (
              <span className="sp-purse">
                <Icon name="wallet" />
                <span>
                  <i style={width(funds)} />
                </span>
              </span>
            )}
          </Row>
        ))}
      </div>
      {mode === 'agency' ? (
        <div className="sp-panel sheet">
          <span className="sp-stamp">
            <Icon name="chart" />
          </span>
          <strong>{words.report}</strong>
          <small>Velo Nord</small>
          <Curve points={rise} tone="search-clicks" />
          <Bars widths={[100, 72]} />
        </div>
      ) : (
        <div className="sp-panel sheet">
          <strong>{words.topUp}</strong>
          <span className="sp-sums">
            <i />
            <i className="on" />
            <i />
          </span>
          <span className="sp-key">{words.checkout}</span>
        </div>
      )}
    </div>
  )
}

// What somebody without an invitation sees.
export function Door({
  access,
  words,
}: {
  access: 'closed' | 'code' | 'approval'
  words: PictureWords
}) {
  return (
    <div className="sp-door">
      <div className="sp-panel">
        {access === 'code' ? (
          <>
            <strong>{words.confirmMail}</strong>
            <small>{words.sixDigits}</small>
            <span className="sp-code">
              {['4', '0', '7', '1', '', ''].map((digit, index) => (
                <i key={index} className={digit ? undefined : 'nil'}>
                  {digit}
                </i>
              ))}
            </span>
            <span className="sp-key">{words.next}</span>
          </>
        ) : (
          <>
            <span className={'sp-stamp ' + (access === 'approval' ? 'wait' : 'shut')}>
              <Icon name={access === 'approval' ? 'clock' : 'shield'} />
            </span>
            <strong>{access === 'approval' ? words.requestSent : words.invitedOnly}</strong>
            <small>{access === 'approval' ? words.requestText : words.invitedText}</small>
          </>
        )}
      </div>
    </div>
  )
}

// The services that run along.
export function CrawlScene() {
  return (
    <div className="sp-serve sp-crawl">
      <span className="sp-page" />
      <span className="sp-tree" />
      <span className="sp-leafs">
        {[1, 2, 3, 4].map((page) => (
          <span key={page} className="sp-page">
            <b>
              <Icon name="check" />
            </b>
          </span>
        ))}
      </span>
    </div>
  )
}
export function SuggestScene({ on }: { on: boolean }) {
  return (
    <div className="sp-serve sp-suggest" data-off={!on || undefined}>
      <span className="sp-in">
        <Icon name="search" />
        <span>
          {on && 'harley umb'}
          <i />
        </span>
      </span>
      <span className="sp-list">
        {['au', 'au ideen', 'au kosten'].map((rest) => (
          <span key={rest}>
            harley umb<b>{rest}</b>
          </span>
        ))}
      </span>
    </div>
  )
}
export function BackupScene() {
  return (
    <div className="sp-serve sp-backup">
      <span className="sp-disk">
        <Icon name="layers" />
      </span>
      <span className="sp-flow" />
      <span className="sp-disk safe">
        <Icon name="shield" />
      </span>
      <span className="sp-week">
        {[1, 2, 3, 4, 5, 6, 7].map((day) => (
          <i key={day} />
        ))}
      </span>
    </div>
  )
}
export function WorkerScene() {
  return (
    <div className="sp-serve sp-worker">
      {[92, 58, 24].map((share) => (
        <span key={share} className="sp-job">
          <i style={width(share)} />
        </span>
      ))}
    </div>
  )
}
export type LegalPage = 'imprint' | 'privacy' | 'terms'
export const legalIcons: Record<LegalPage, SymbolName> = {
  imprint: 'org',
  privacy: 'shield',
  terms: 'pages',
}
export function Paper({ page, on }: { page: LegalPage; on: boolean }) {
  return (
    <span className={'sp-paper' + (on ? ' on' : '')}>
      <Icon name={legalIcons[page]} />
      <Bars widths={[90, 70, 82, 46]} />
    </span>
  )
}
// Our own mark, where Connect delivers.
export function ConnectMark({ big = false }: { big?: boolean }) {
  return (
    <span className={'su-cf' + (big ? ' big' : '')} aria-hidden="true">
      <span className="brand-mark" />
    </span>
  )
}
