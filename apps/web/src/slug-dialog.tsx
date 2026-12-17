import { useState } from 'react'
import type { z } from 'zod'
import { OrgSlug, WorkspaceSlug } from '@crawlfoundry/contracts/addresses'
import { Button, Dialog, Field, Notice, Panel } from '@crawlfoundry/ui'
import { errorLabel, RequestError } from './api.ts'
import { useSessionPage } from './context.ts'
import type { Label } from './messages.ts'

// Changes the readable address of an organization or website. Only owners and
// admins see it. The server checks the role again and keeps the old address for
// members, so existing links keep working.
export function SlugPanel({
  kind,
  slug,
  save,
  canManage,
}: {
  kind: 'organization' | 'workspace'
  slug: string | undefined
  save: (value: string) => Promise<{ slug: string }>
  canManage: boolean
}) {
  const { t, feed } = useSessionPage()
  const [open, setOpen] = useState(false)
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<Label>()
  if (!slug) return null
  const schema: z.ZodType<string> = kind === 'organization' ? OrgSlug : WorkspaceSlug
  const valid = schema.safeParse(value).success
  const example = kind === 'organization' ? 'adSlugOrgHint' : 'adSlugSiteHint'
  const close = () => {
    if (busy) return
    setOpen(false)
    setMessage(undefined)
  }
  async function submit() {
    if (busy || !valid || value === slug) return
    setBusy(true)
    setMessage(undefined)
    try {
      const result = await save(value)
      // The address bar follows the new slug without a new history entry.
      const parts = location.pathname.split('/')
      const index = kind === 'organization' ? 2 : parts[3] === 'w' ? 4 : -1
      if (index > 0 && parts[index] === slug) {
        parts[index] = result.slug
        history.replaceState(history.state, '', parts.join('/') + location.search)
      }
      setOpen(false)
      setMessage('adSlugSaved')
      feed.refresh()
    } catch (e) {
      setMessage(e instanceof RequestError && e.code === 'conflict' ? 'adSlugTaken' : errorLabel(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Panel title={t('adSlug')}>
      <div className="org-form">
        <p className="sub">{t(example, { slug })}</p>
        <div className="actions org-form-footer">
          <span className="sub" role="status">
            {message === 'adSlugSaved' && !open ? t('adSlugSaved') : ''}
          </span>
          {canManage && (
            <Button
              icon="edit"
              onClick={() => {
                setValue(slug)
                setMessage(undefined)
                setOpen(true)
              }}
            >
              {t('adSlugChange')}
            </Button>
          )}
        </div>
      </div>
      {open && (
        <Dialog close={close} closeLabel={t('close')} title={t('adSlugChange')}>
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault()
              submit().catch(feed.fail)
            }}
          >
            <Field
              label={t('adSlug')}
              type="text"
              maxLength={kind === 'organization' ? 40 : 100}
              value={value}
              disabled={busy}
              change={(next) => {
                setValue(next.trim().toLowerCase())
                setMessage(undefined)
              }}
            />
            <p className="sub">{t(valid ? example : 'adSlugFormat', { slug: valid ? value : slug })}</p>
            {message && message !== 'adSlugSaved' && <Notice alert title={t(message)} />}
            <div className="actions">
              <Button onClick={close} disabled={busy}>
                {t('cancel')}
              </Button>
              <Button type="submit" variant="primary" disabled={busy || !valid || value === slug}>
                {t('save')}
              </Button>
            </div>
          </form>
        </Dialog>
      )}
    </Panel>
  )
}
