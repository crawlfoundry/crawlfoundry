import { useState } from 'react'
import { OrgSlug } from '@crawlfoundry/contracts/addresses'
import type { SlugWindow } from '@crawlfoundry/contracts/slugs'
import { Button, Dialog, Field, Notice, Panel } from '@crawlfoundry/ui'
import { displayDate, useSessionPage } from './context.ts'
import { useSlugChange } from './slug-change.ts'

// The readable address of an organization. Only owners and admins see it.
export function SlugPanel({
  slug,
  slugWindow,
  save,
}: {
  slug: string | undefined
  slugWindow: SlugWindow | undefined
  save: (value: string) => Promise<{ slug: string }>
}) {
  const { t, locale } = useSessionPage()
  const [open, setOpen] = useState(false)
  const [saved, setSaved] = useState(false)
  const [value, setValue] = useState('')
  const state = useSlugChange({ kind: 'organization', slug, slugWindow, save })
  const { busy, blocked, correction, next, problem } = state
  if (!slug) return null
  const valid = OrgSlug.safeParse(value).success
  const close = () => {
    if (!busy) setOpen(false)
  }
  return (
    <Panel title={t('adSlug')}>
      <div className="org-form">
        <p className="sub">{t('adSlugOrgHint', { slug })}</p>
        <div className="actions org-form-footer">
          <span className="sub" role="status">
            {saved && !open ? t('adSlugSaved') : ''}
          </span>
          <Button
            icon="edit"
            onClick={() => {
              state.dismiss()
              setValue(slug)
              setSaved(false)
              setOpen(true)
            }}
          >
            {t('adSlugChange')}
          </Button>
        </div>
      </div>
      {open && (
        <Dialog close={close} closeLabel={t('close')} title={t('adSlugChange')}>
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault()
              if (blocked || !valid) return
              state.submit(value, () => {
                setOpen(false)
                setSaved(true)
              })
            }}
          >
            <Field
              label={t('adSlug')}
              type="text"
              maxLength={40}
              value={value}
              disabled={busy || blocked}
              change={(text) => {
                setValue(text.trim().toLowerCase())
                state.dismiss()
              }}
            />
            <p className="sub">
              {valid ? t('adSlugOrgHint', { slug: value }) : t('adSlugFormat', { slug })}
            </p>
            <p className="sub" role="status">
              {correction && t('adSlugCorrection', { date: displayDate(correction, locale) })}{' '}
              {next ? t('adSlugNext', { date: displayDate(next, locale) }) : t('adSlugRule')}
            </p>
            {problem && <Notice alert title={t(problem)} />}
            <div className="actions">
              <Button onClick={close} disabled={busy}>
                {t('cancel')}
              </Button>
              <Button
                type="submit"
                variant="primary"
                disabled={busy || blocked || !valid || value === slug}
              >
                {t('save')}
              </Button>
            </div>
          </form>
        </Dialog>
      )}
    </Panel>
  )
}
