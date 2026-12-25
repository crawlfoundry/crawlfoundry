import './closure.css'
import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { HeldClosures } from '@crawlfoundry/contracts/closure'
import { Button, DataTable, Field, Panel } from '@crawlfoundry/ui'
import { Form } from './admin-dialogs.tsx'
import { Two } from './admin-parts.tsx'
import { closureApi, day } from './closure-api.ts'
import { useSessionPage } from './context.ts'
import { euro } from './order-money.tsx'

type Held = HeldClosures['items'][number]

// Deletions that wait for a decision about purchased balance. Without one there is no panel.
export function HeldDeletions() {
  const { t, locale, data } = useSessionPage()
  const { session } = data.identity
  const queries = useQueryClient()
  const key = ['held-closures', session]
  const query = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => closureApi.held(session, signal),
    retry: false,
    gcTime: 0,
  })
  const [open, setOpen] = useState<Held>()
  const [reason, setReason] = useState('')
  const items = query.data?.items ?? []
  if (!items.length) return null
  // Nothing is deleted for good while no date is named, so there is nothing to approve either.
  const dated = items.some((item) => item.dueAt)
  const released = (item: Held) => item.releasedCents === item.paidCents
  return (
    <Panel className="ad-list">
      <div className="toolbar">
        <div className="cell-label">
          <strong>{t('arcHeld')}</strong>
          <span className="sub">{t(dated ? 'arcHeldText' : 'arcHeldOpen')}</span>
        </div>
      </div>
      <DataTable<Held>
        caption={t('arcHeld')}
        rows={items}
        identify={(item) => item.id}
        empty={null}
        columns={[
          {
            id: 'name',
            title: t('adOrganization'),
            mobile: true,
            sort: (item) => item.name,
            display: (item) => (
              <Two
                top={item.name}
                sub={t(item.dueAt ? 'arcDueShort' : 'arcOrgSince', {
                  date: day(item.dueAt ?? item.at, locale),
                })}
              />
            ),
          },
          {
            id: 'paid',
            title: t('arcHeldAmount'),
            numeric: true,
            sort: (item) => item.paidCents,
            display: (item) => euro(item.paidCents, locale),
          },
          {
            id: 'due',
            title: t(dated ? 'arcHeldDue' : 'arcDeletedAt'),
            sort: (item) => item.dueAt ?? item.at,
            display: (item) => day(item.dueAt ?? item.at, locale),
          },
          {
            id: 'act',
            title: t('arcActions'),
            header: <span className="sr">{t('arcActions')}</span>,
            mobile: true,
            display: (item) =>
              !item.dueAt ? null : released(item) ? (
                t('arcReleased')
              ) : (
                <Button
                  onClick={() => {
                    setReason('')
                    setOpen(item)
                  }}
                >
                  {t('arcRelease')}
                </Button>
              ),
          },
        ]}
      />
      {open && (
        <Form
          title={t('arcReleaseAsk', { name: open.name })}
          label={t('arcRelease')}
          ready={!!reason.trim()}
          close={() => setOpen(undefined)}
          run={async () => {
            const next = await closureApi.release(session, {
              id: open.id,
              paidCents: open.paidCents,
              reason: reason.trim(),
            })
            queries.setQueryData(key, next)
          }}
        >
          <p>{t('arcReleaseText', { amount: euro(open.paidCents, locale) })}</p>
          <Field label={t('arcReason')} type="text" maxLength={480} value={reason} change={setReason} />
        </Form>
      )}
    </Panel>
  )
}
