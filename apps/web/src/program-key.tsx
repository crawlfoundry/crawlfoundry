import { useState } from 'react'
import type { Connection, CreatedConnection } from '@crawlfoundry/contracts/agent/connections'
import type { Organization } from '@crawlfoundry/contracts/organization'
import { Button, Field, Notice } from '@crawlfoundry/ui'
import { errorLabel } from './api.ts'
import { limitText } from './connect-parts.tsx'
import { useSessionPage } from './context.ts'
import { useAllowing } from './program-allow.tsx'
import { usePrograms } from './program-api.ts'
import { agreed, freshChoice, groupsOf, mayAsk, moneyFits, rightsOf } from './program-choice.ts'
import { CopyLine } from './program-copy.tsx'
import type { Customer } from './program-guide.ts'
import { Waiting, Wire } from './program-marks.tsx'
import { usePayer, type PayerInfo } from './program-money-api.ts'
import { agreement, longestAgreement, type RightsProps } from './program-rights.tsx'
import { FineRow, Sentence, siteText, Steady } from './program-sentence.tsx'

// As long as a real key, for the room its first showing needs.
const blankKey = 'cfk_' + '0'.repeat(64)

// A key for own code: choose, copy it once, and see the first call arrive. The three steps
// lie on top of each other, so the panel has one size.
export function KeyGuide({
  organization,
  customer,
  siteId,
  connections,
  payer,
  address,
  made,
  keep,
  view,
  on,
}: {
  organization: Organization
  customer: Customer
  siteId: string | undefined
  connections: Connection[]
  // Undefined while this installation sells nothing to programs.
  payer: PayerInfo | undefined
  address: string
  // The page keeps the key while it is open. It is never stored.
  made: CreatedConnection | undefined
  keep: (made: CreatedConnection) => void
  view: (connection: Connection) => void
  // Whether this guide is the one in view. Only that one has a main action.
  on: boolean
}) {
  const { t, locale, data, feed } = useSessionPage()
  const { api } = usePrograms(organization)
  const canBuy = !!payer
  const { refetch } = usePayer(organization)
  const consent = payer?.consent ?? null
  const [missing] = useState(consent)
  const allowing = useAllowing({ t, locale }, data.identity.session, () => {
    refetch().catch(feed.fail)
  })
  const [name, setName] = useState(t('vaOwn'))
  const [choice, set] = useState(() => freshChoice(canBuy ? 'buy' : 'work', siteId ? [siteId] : []))
  // One number per form, so a repeated request never creates two keys.
  const [requestId] = useState(() => crypto.randomUUID())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>()
  const label = name.trim()
  const domains = customer.sites.filter((s) => choice.sites.includes(s.id)).map((s) => s.domain)
  const [domain = ''] = domains
  const fits = moneyFits(choice.budget) && (!choice.budget || groupsOf(choice).length > 0)
  const used = !!made && connections.some((c) => c.id === made.connection.id && c.lastUsed !== null)
  async function create() {
    const budget = agreed(choice, payer, locale)
    setBusy(true)
    setError(undefined)
    try {
      keep(
        await api.create({
          kind: 'api',
          label,
          customerId: customer.customerId,
          sites: choice.sites as CreatedConnection['connection']['sites'][number]['id'][],
          rights: rightsOf(choice),
          lifetimeDays: choice.end === '' ? null : (Number(choice.end) as 30 | 90 | 365),
          requestId,
          ...(budget && { budget }),
        }),
      )
      feed.refresh()
    } catch (failure) {
      setError(failure)
    } finally {
      setBusy(false)
    }
  }
  const rights: RightsProps = {
    choice,
    set,
    name: label || t('vaOwn'),
    sites: customer.sites,
    canBuy,
    shell: { t, locale },
  }
  const token = made && !used ? made.token : blankKey
  const rightsButton = made && (
    <Button icon="sliders" onClick={() => view(made.connection)}>
      {t('vaShowRights')}
    </Button>
  )
  return (
    <>
      <form
        className="va-stage"
        inert={!!made}
        onSubmit={(event) => {
          event.preventDefault()
          if (label && choice.sites.length && fits && !busy && !made) create().catch(feed.fail)
        }}
      >
        <Wire t={t} id="own" name={t('vaOwn')} state="open" />
        <h3>{t('vaOwnTitle')}</h3>
        <Field
          type="text"
          name="label"
          label={t('vaKeyName')}
          value={name}
          change={setName}
          maxLength={80}
          autoComplete="off"
        />
        <Sentence
          {...rights}
          site={{
            text: siteText(t, domains),
            value: choice.sites[0] ?? '',
            options: customer.sites.map((s) => ({ value: s.id, label: s.domain })),
            change: (id) => set({ ...choice, sites: [id] }),
          }}
        />
        <p className="sub">
          <Steady spare={longestAgreement(rights, [payer?.payerName ?? organization.name])}>
            {agreement(rights, payer)}
          </Steady>
        </p>
        <FineRow {...rights} withEnd withBudget={canBuy} />
        {allowing.line(missing, consent, mayAsk(rightsOf(choice)))}
        {error !== undefined && <Notice alert tone="red" title={t(errorLabel(error))} />}
        <div className="va-next">
          <Button
            type="submit"
            variant={on && !made ? 'primary' : 'plain'}
            icon={busy ? 'loading' : 'plus'}
            disabled={busy || !label || !choice.sites.length || !fits}
          >
            {choice.budget?.perPeriodCents
              ? t('vaMakeKeyBudget', { amount: limitText(choice.budget.perPeriodCents, locale) })
              : t(choice.budget ? 'vaGoAmount' : 'vaMakeKey')}
          </Button>
        </div>
      </form>
      <div className="va-stage" inert={!made || used}>
        <Wire t={t} id="own" name={label} state="waiting" />
        <h3>{t('vaOwnTitle')}</h3>
        <ol className="va-steps">
          <li data-n={1}>
            <div>
              <CopyLine t={t} what={t('vaKeyOnce')} text={token} />
            </div>
          </li>
          <li data-n={2}>
            <div>
              <CopyLine
                t={t}
                what={t('vaKeyExample')}
                text={`curl ${made?.resource ?? address}/sites -H "Authorization: Bearer ${token}"`}
              />
            </div>
          </li>
        </ol>
        <div className="va-next">
          <Waiting title={t('vaWaitingOwn')} text={t('vaWaitingText')} />
          {rightsButton}
        </div>
      </div>
      {made && used && (
        <div className="va-stage">
          <Wire t={t} id="own" name={made.connection.label} state="done" />
          <div role="status">
            <h3>{t('vaDoneTitle', { program: made.connection.label })}</h3>
          </div>
          <p>{t('vaOwnDone', { domain: made.connection.sites[0]?.domain ?? domain })}</p>
          <div className="va-next">{rightsButton}</div>
        </div>
      )}
      {allowing.window}
    </>
  )
}
