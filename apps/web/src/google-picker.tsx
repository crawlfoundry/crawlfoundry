import { useState } from 'react'
import { Badge, Button, Check, Dialog, Field, Notice, Select } from '@crawlfoundry/ui'
import { GoogleRequest, type AccountList, type GoogleProvider } from '@crawlfoundry/contracts/google'
import type { SourceState, Destination, SourceFailure } from '@crawlfoundry/contracts/sources'
import { displayDate, usePage } from './context.ts'
import { ResultPanel, useCommand, useSiteQuery } from './feature-state.tsx'
import { sourceName, SourceError } from './source-info.tsx'

function Setup({ data }: { data: AccountList }) {
  const { t } = usePage()
  if (!data.operator)
    return (
      <Notice
        icon="settings"
        title={t('gcSetup')}
        description={t('gcOperator', { service: sourceName(t, data.provider) })}
      />
    )
  return (
    <div className="stack compact">
      <h3>{t('gcSetup')}</h3>
      <p>
        {t('gcSteps', {
          api:
            data.provider === 'gsc'
              ? 'Google Search Console API'
              : 'Google Analytics Admin API & Google Analytics Data API',
        })}
      </p>
      <div className="stack compact">
        <strong>{t('gcCallback')}</strong>
        <code className="url-path">{data.callback}</code>
      </div>
      <p className="sub">{t('gcGrant')}</p>
    </div>
  )
}
type Selection = { account: string; items: Destination[]; target: string }
type Account = AccountList['accounts'][number]
type Options = {
  provider: GoogleProvider
  close: () => void
  back?: () => void
  state?: SourceState
  complete?: (next: SourceState) => void
  // The answer of the Google consent (account ID, failed, cancelled). The overview
  // takes it from the address once and passes it on.
  consent?: string | undefined
}
export function useGoogleAccounts(provider: GoogleProvider, enabled = true) {
  const { client } = usePage()
  return useSiteQuery(
    ['google-accounts', provider],
    (signal) => client.googleAccounts(provider, signal),
    enabled,
  )
}

export function GooglePicker({ provider, close, back, state, complete, consent }: Options) {
  const { site, t, client, locale } = usePage()
  const query = useGoogleAccounts(provider)
  const { run, pending, problem, clear } = useCommand()
  const [selection, pick] = useState<Selection>()
  const [issue, fail] = useState<SourceFailure>()
  const [chosen, select] = useState<string>()
  const [adding, add] = useState(false)
  const [label, set] = useState(
    provider === 'gsc' && state ? ('Search Console · ' + site.domain).slice(0, 100) : '',
  )
  const [shared, share] = useState(false)
  const [removing, remove] = useState<Account>()
  const target = state?.source?.target
  const replacing = state?.source?.id
  const input = GoogleRequest.safeParse({ provider, label, shared })
  const service = sourceName(t, provider)
  const title = state
    ? t('gcTitle', { service, domain: site.domain })
    : t('gcAccounts') + ' · ' + service
  function reset() {
    fail(undefined)
    clear()
    pick(undefined)
    remove(undefined)
    add(false)
  }
  function properties(account: string) {
    fail(undefined)
    run(
      () => client.sourceSites({ provider, account }),
      (result) => {
        if (!result.ok) {
          fail(result.issue)
          return
        }
        const items = target ? result.items.filter((v) => v.id === target) : result.items
        const exact = items.find((v) => v.id === 'sc-domain:' + site.domain)
        pick({ account, items, target: exact?.id ?? (items.length === 1 ? items[0]?.id : '') ?? '' })
      },
    )
  }
  function confirm({ account, target }: Selection) {
    if (!complete || !target) return
    const request = crypto.randomUUID()
    fail(undefined)
    run(
      () =>
        client.sourceConnect({
          request,
          input: { login: { provider, account }, target, ...(replacing ? { replace: replacing } : {}) },
        }),
      (result) => {
        if (!result.ok) fail(result.issue)
        else complete(result.state)
      },
    )
  }
  return (
    <Dialog
      title={title}
      closeLabel={t('close')}
      close={() => {
        if (!pending) close()
      }}
    >
      <ResultPanel query={query}>
        {(data) => {
          const returned = data.accounts.find((a) => a.id === consent)
          const account = data.accounts.find((a) => a.id === chosen) ?? returned ?? data.accounts[0]
          const create = adding || !account
          const done = removing || selection || adding ? reset : (back ?? close)
          const canForget = account && !account.inUse && (account.own || (account.shared && data.owner))
          function consentNotices() {
            return (
              <>
                {consent === 'failed' && <Notice tone="amber" icon="warning" title={t('gcFailure')} />}
                {consent === 'cancelled' && <Notice icon="offline" title={t('gcCancel')} />}
                {returned && !chosen && !adding && !removing && !selection && (
                  <Notice
                    icon="check"
                    tone="teal"
                    title={t(state ? 'gcAccountReady' : 'gcStored', { name: site.organization })}
                  />
                )}
                {!data.configured && <Setup data={data} />}
              </>
            )
          }

          function pickerActions() {
            return (
              <div className="feature-row split">
                <Button disabled={pending} onClick={done}>
                  {t(done === reset || back ? 'back' : 'close')}
                </Button>
                {removing ? (
                  <Button
                    disabled={pending}
                    icon="trash"
                    onClick={() =>
                      run(
                        () => client.googleForget({ account: removing.id, provider }),
                        () => {
                          reset()
                          select(undefined)
                          query.refetch().catch(() => undefined)
                        },
                      )
                    }
                  >
                    {t('gcRemove')}
                  </Button>
                ) : selection ? (
                  selection.items.length > 0 && (
                    <Button
                      variant="primary"
                      icon={pending ? 'loading' : 'check'}
                      disabled={pending || !selection.target}
                      onClick={() => confirm(selection)}
                    >
                      {t('gcConfirm')}
                    </Button>
                  )
                ) : (
                  data.configured &&
                  state &&
                  account &&
                  !adding && (
                    <Button
                      variant="primary"
                      icon={pending ? 'loading' : 'right'}
                      disabled={pending}
                      onClick={() => properties(account.id)}
                    >
                      {t('gcProperties')}
                    </Button>
                  )
                )}
              </div>
            )
          }

          return (
            <div className="stack source-flow">
              {consentNotices()}
              {removing ? (
                <Notice
                  tone="amber"
                  icon="trash"
                  title={t('gcRemove')}
                  description={t('gcRemoveHint', { name: removing.label })}
                />
              ) : selection ? (
                <div className="stack compact">
                  <h3>{t('gcProperty')}</h3>
                  {selection.items.length ? (
                    <>
                      <Select
                        label={t('gcProperty')}
                        disabled={pending}
                        value={selection.target}
                        options={[
                          ...(!selection.target ? [{ value: '', label: t('gcProperty') }] : []),
                          ...selection.items.map((v) => ({
                            value: v.id,
                            label: v.name === v.id ? v.id : v.name + ' · ' + v.id,
                          })),
                        ]}
                        change={(value) => {
                          fail(undefined)
                          pick({ ...selection, target: value })
                        }}
                      />
                      <p className="sub">{t('gcExact', { domain: site.domain })}</p>
                      {target && <p>{t('gcReplace', { property: target })}</p>}
                    </>
                  ) : (
                    <Notice
                      icon="search"
                      title={t('gcNone')}
                      description={t('gcHelp', { domain: site.domain })}
                    />
                  )}
                </div>
              ) : create && data.configured ? (
                <form
                  className="stack compact"
                  onSubmit={(event) => {
                    event.preventDefault()
                    if (input.success)
                      run(
                        () => client.googleBegin(input.data),
                        (result) => window.location.assign(result.url),
                      )
                  }}
                >
                  <h3>{t('gcCreate')}</h3>
                  <p>{t(provider === 'gsc' ? 'gcReadSearch' : 'gcReadAnalytics')}</p>
                  <Field
                    type="text"
                    label={t('gcName')}
                    value={label}
                    change={set}
                    maxLength={100}
                    disabled={pending}
                    autoComplete="off"
                  />
                  <Check
                    label={t('gcShare', { name: site.organization })}
                    checked={shared}
                    change={share}
                    disabled={pending}
                  />
                  <p className="sub">{t(shared ? 'gcSharing' : 'gcWho')}</p>
                  {data.testing && (
                    <Notice icon="clock" tone="blue" title={t('gcTest')} description={t('gcExpiry')} />
                  )}
                  <div className="feature-row">
                    <Button
                      type="submit"
                      variant="primary"
                      icon={pending ? 'loading' : 'link'}
                      disabled={pending || !input.success}
                    >
                      {t('gcSign')}
                    </Button>
                  </div>
                </form>
              ) : account ? (
                <div className="stack compact">
                  <h3>{t('gcAccount')}</h3>
                  <p>{state ? t('gcIntro', { name: site.organization }) : t('gcAccountOnly')}</p>
                  <Select
                    label={t('gcAccount')}
                    value={account.id}
                    change={(id) => {
                      reset()
                      select(id)
                    }}
                    disabled={pending}
                    options={data.accounts.map((a) => ({
                      value: a.id,
                      label: a.label + ' · ' + displayDate(a.createdAt, locale),
                    }))}
                  />
                  <div className="feature-row">
                    <Badge icon={account.shared ? 'team' : 'user'}>
                      {t(account.shared ? 'gcShared' : 'gcPrivate')}
                    </Badge>
                    {account.inUse && (
                      <Badge tone="teal" icon="link">
                        {t('gcBound')}
                      </Badge>
                    )}
                  </div>
                  <div className="feature-row split">
                    {data.configured && (
                      <Button
                        variant="link"
                        icon="plus"
                        onClick={() => {
                          reset()
                          add(true)
                        }}
                        disabled={pending}
                      >
                        {t('gcNew')}
                      </Button>
                    )}
                    {canForget && (
                      <Button
                        variant="ghost"
                        icon="trash"
                        onClick={() => {
                          reset()
                          remove(account)
                        }}
                        disabled={pending}
                      >
                        {t('gcRemove')}
                      </Button>
                    )}
                  </div>
                </div>
              ) : null}
              {issue && <SourceError issue={issue} />}
              {problem}
              {pickerActions()}
            </div>
          )
        }}
      </ResultPanel>
    </Dialog>
  )
}
