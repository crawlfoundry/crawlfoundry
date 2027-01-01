import './admin-board.css'
import { useState, type ReactNode } from 'react'
import type { OperatorOrganization } from '@crawlfoundry/contracts/operator-board'
import { Button, DataTable, Icon, Loading, State, type SymbolName } from '@crawlfoundry/ui'
import { Broken, Hint } from './admin-board-parts.tsx'
import { GiftDialog } from './admin-gift.tsx'
import { Stamp, SubHead, Two } from './admin-parts.tsx'
import { RequestError } from './api.ts'
import { ageText } from './admin-runs-data.ts'
import { displayDate, useSessionPage } from './context.ts'
import { useOrganization } from './operator-board-api.ts'
import { euro } from './order-money.tsx'
import { SettingsSection } from './site-settings-form.tsx'

const roles = { owner: 'tmOwner', admin: 'tmAdmin', member: 'tmMember' } as const
const most = 6

// Everything the operator may know about one organization. What it works on stays with it.
export function AdminOrganization({ id }: { id: string }) {
  const { t, go } = useSessionPage()
  const query = useOrganization(id)
  if (query.isPending) return <Loading label={t('loading')} />
  if (query.data) return <Details team={query.data} />
  const gone = query.error instanceof RequestError && query.error.code === 'not_found'
  return (
    <SettingsSection title={t('adOrganization')}>
      {gone ? (
        <State
          title={t('obTeamGone')}
          action={
            <Button onClick={() => go('/betreiber', { s: 'organizations' })}>{t('obToTeams')}</Button>
          }
        />
      ) : (
        <Broken title="obTeamFailed" text="obTeamFailedText" query={query} />
      )}
    </SettingsSection>
  )
}

function Details({ team }: { team: OperatorOrganization }) {
  const { t, locale, go, href } = useSessionPage()
  const [giving, give] = useState(false)
  const money = (cents: number) => euro(cents, locale)
  const { open, payments, members, links, origins } = team
  const limits = team.limits.filter(
    ({ unit, period }) => unit === 'cents' && (period === 'daily' || period === 'monthly'),
  )
  const gifted = origins ? origins.start.usableCents + origins.goodwill.usableCents : 0
  const since =
    team.createdAt && new Intl.DateTimeFormat(locale, { dateStyle: 'long' }).format(team.createdAt)
  const figures = [
    {
      name: t('payBalance'),
      value: money(team.availableCents),
      sub: gifted ? t('obGiftedPart', { amount: money(gifted) }) : t('obAvailable'),
    },
    { name: t('obSpent'), value: money(team.monthCents), sub: t('obMonthSoFar') },
    {
      name: t('obWebsites'),
      value: team.websites.length.toLocaleString(locale),
      sub: t('obOnlyCount'),
      hint: t('obOnlyCountText'),
    },
    {
      name: t('obOpenRuns'),
      value: open.runs.toLocaleString(locale),
      sub: open.runs ? t('osAtMost', { amount: money(open.maximumCents) }) : t('obNothingRuns'),
    },
  ]
  const order = { owner: 0, admin: 1, member: 2 }
  const people = members.toSorted((a, b) => order[a.role] - order[b.role])
  return (
    <>
      <SubHead
        to={{ s: 'organizations' }}
        title={team.name}
        sub={[team.ownerEmail, since && t('obMemberSince', { at: since })].filter(Boolean).join(', ')}
        body={
          <dl className="ob-figures" aria-label={t('obAtAGlance')}>
            {figures.map(({ name, value, sub, hint }) => (
              <div key={name}>
                <dt>{name}</dt>
                <dd>
                  <b>{value}</b>
                  <span className={hint ? 'sub ob-hint' : 'sub'} title={hint}>
                    {sub}
                  </span>
                </dd>
              </div>
            ))}
          </dl>
        }
      >
        {team.credit && (
          <Button variant="primary" icon="plus" onClick={() => give(true)}>
            {t('obGift')}
          </Button>
        )}
      </SubHead>
      <div className="ob-pair">
        {origins ? (
          <Origins origins={origins} />
        ) : (
          <Listed
            title={t('payBalance')}
            items={[
              { id: 'stock', top: t('obStock'), end: money(team.balanceCents) },
              { id: 'gifted', top: <Hint text={t('obGifted')} help={t('obGiftedUnknown')} />, end: '–' },
              {
                id: 'reserved',
                top: <Hint text={t('obReserved')} help={t('obReservedText')} />,
                end: money(-team.reservedCents),
              },
              { id: 'free', top: t('obFree'), end: <strong>{money(team.availableCents)}</strong> },
            ]}
          />
        )}
        <Listed
          title={t('adMembers')}
          items={people.map(({ id, name, role }) => ({
            id,
            top: (
              <Button
                variant="link"
                className="ad-name"
                href={href('/betreiber', { s: 'users', entry: id })}
                onClick={() => go('/betreiber', { s: 'users', entry: id })}
              >
                {name}
              </Button>
            ),
            end: t(roles[role]),
          }))}
          empty={{ icon: 'team', top: t('adNoOwner') }}
        />
      </div>
      <div className="ob-pair">
        <Listed
          title={t('obPayments')}
          items={payments.map(({ id, at, cents }) => ({
            id,
            top: <Stamp at={at} />,
            end: <strong>{money(cents)}</strong>,
          }))}
          empty={{ icon: 'wallet', top: t('obNoPayment'), sub: t('obNoPaymentText') }}
        />
        <Listed
          title={t('obLinked')}
          items={links.map((link) => ({
            id: link.id,
            top: <Linked link={link} />,
            end: (
              <span title={t('obLinkUsed')}>
                <Two
                  top={money(link.monthCents)}
                  sub={
                    link.monthlyCents === null
                      ? t('obNoLinkLimit')
                      : t('obOfLinkLimit', { amount: money(link.monthlyCents) })
                  }
                />
              </span>
            ),
          }))}
          empty={{ icon: 'link', top: t('obNoLink'), sub: t('obNoLinkText') }}
        />
      </div>
      {limits.length > 0 && (
        <Listed
          title={t('fundsLimits')}
          items={limits.map(({ period, used, maximum }) => ({
            id: period,
            top: t(period === 'daily' ? 'obToday' : 'obThisMonth'),
            end: <Two top={money(used)} sub={t('adOfLimit', { limit: money(maximum) })} />,
          }))}
        />
      )}
      {giving && <GiftDialog team={team} close={() => give(false)} />}
    </>
  )
}

function Linked({ link }: { link: OperatorOrganization['links'][number] }) {
  const { t, locale } = useSessionPage()
  const { name, host, paused, seenAt, since } = link
  const contact = paused
    ? t('obLinkPaused')
    : seenAt
      ? t('obLinkSeen', { age: ageText(Date.now() - seenAt, locale) })
      : t('obLinkSince', { at: displayDate(since, locale) })
  // An installation is called after its address until somebody names it.
  const top = name ?? host ?? t('obLinkOn')
  const details = [host && host !== top && host, contact]
  if (link.dailyCents !== null)
    details.push(t('fundsDayLimit', { amount: euro(link.dailyCents, locale) }))
  return <Two top={top} sub={details.filter(Boolean).join(', ')} />
}

const sources = { paid: 'obPaidIn', start: 'obStartCredit', goodwill: 'obGoodwill' } as const
type Origins = NonNullable<OperatorOrganization['origins']>
function Origins({ origins }: { origins: Origins }) {
  const { t, locale } = useSessionPage()
  const rows = (['paid', 'start', 'goodwill'] as const).map((id) => ({ id, ...origins[id] }))
  return (
    <SettingsSection title={t('payBalance')}>
      <div className="ob-origins">
        <DataTable
          caption={t('payBalance')}
          rows={rows}
          identify={(row) => row.id}
          empty={null}
          columns={[
            { id: 'origin', title: t('obOrigin'), mobile: true, display: (row) => t(sources[row.id]) },
            {
              id: 'left',
              title: t('obLeft'),
              numeric: true,
              mobile: true,
              display: (row) => euro(row.leftCents, locale),
            },
            {
              id: 'usable',
              title: t('obUsable'),
              header: <Hint text={t('obUsable')} help={t('obUsableText')} />,
              numeric: true,
              mobile: true,
              display: (row) => euro(row.usableCents, locale),
            },
          ]}
        />
      </div>
    </SettingsSection>
  )
}

// A short list that says what belongs there while it is empty.
function Listed({
  title,
  items,
  empty,
}: {
  title: string
  items: { id: string; top: ReactNode; end: ReactNode }[]
  empty?: { icon: SymbolName; top: string; sub?: string }
}) {
  const { t } = useSessionPage()
  const [all, showAll] = useState(false)
  const shown = all ? items : items.slice(0, most)
  return (
    <SettingsSection title={title}>
      {items.length > 0 || !empty ? (
        <ul className="ad-rows">
          {shown.map(({ id, top, end }) => (
            <li key={id}>
              <span className="ob-grow">{top}</span>
              <span className="ad-end">{end}</span>
            </li>
          ))}
          {items.length > shown.length && (
            <li>
              <Button variant="link" onClick={() => showAll(true)}>
                {t('obShowAll', { count: items.length })}
              </Button>
            </li>
          )}
        </ul>
      ) : (
        <div className="ob-none">
          <Icon name={empty.icon} />
          <strong>{empty.top}</strong>
          {empty.sub && <span className="sub">{empty.sub}</span>}
        </div>
      )}
    </SettingsSection>
  )
}
