import { useState, type ReactNode } from 'react'
import {
  BrandFrame,
  Button,
  Check,
  ColorField,
  Dialog,
  Field,
  FileField,
  Loading,
  Notice,
  Segments,
  StepDialog,
} from '@crawlfoundry/ui'
import {
  contrastOnWhite,
  ReportBrand,
  textContrast,
  type ReportBrand as Brand,
} from '@crawlfoundry/contracts/documents'
import { MailAddress } from '@crawlfoundry/contracts/mail'
import type { BrandState } from '@crawlfoundry/contracts/shared-reports'
import { usePage } from './context.ts'
import { useCommand } from './feature-state.tsx'
import { deliveryApi } from './reports-api.ts'
import { useBrand } from './reports-create.tsx'
import { BrandMark, brandStyle } from './report-brand.tsx'

type Scope = 'org' | 'site'
type Draft = Brand & { senderName: string; replyTo: string }
const logoLimit = 150_000

function initialsOf(name: string) {
  const letters = name
    .split(/\s+/)
    .map((word) => word.match(/[\p{L}\p{N}]/u)?.[0] ?? '')
    .join('')
  return (letters || 'CF').slice(0, 2).toUpperCase()
}
function draftOf(state: BrandState, scope: Scope, fallback: string): Draft {
  const record = (scope === 'site' ? state.site : null) ?? state.organization
  const brand = record?.brand
  return {
    agency: brand?.agency ?? fallback,
    initials: brand?.initials ?? initialsOf(fallback),
    contact: brand?.contact ?? null,
    footer: brand?.footer ?? null,
    primary: brand?.primary ?? '#1f4e5f',
    accent: brand?.accent ?? '#e08a3c',
    font: brand?.font ?? 'modern',
    logoLight: brand?.logoLight ?? null,
    logoDark: brand?.logoDark ?? null,
    senderName: record?.senderName ?? '',
    replyTo: record?.replyTo ?? '',
  }
}

function Logo({
  label,
  value,
  change,
}: {
  label: string
  value: string | null
  change: (v: string | null) => void
}) {
  const { t } = usePage()
  const [problem, setProblem] = useState(false)
  return (
    <div className="rs-logo-field">
      <span>{label}</span>
      <FileField
        label={t(value ? 'rsLogoReplace' : 'rsLogoUpload')}
        accept="image/png,image/jpeg,image/webp"
        change={([file]) => {
          if (!file) return
          const reader = new FileReader()
          reader.onload = () => {
            const url = typeof reader.result === 'string' ? reader.result : ''
            const ok = url.length <= logoLimit && /^data:image\/(png|jpeg|webp);base64,/.test(url)
            setProblem(!ok)
            if (ok) change(url)
          }
          reader.readAsDataURL(file)
        }}
      />
      {value && (
        <Button
          variant="ghost"
          icon="trash"
          aria-label={t('rsLogoRemove')}
          onClick={() => change(null)}
        />
      )}
      {problem && <small className="rs-warn">{t('rsLogoTooLarge')}</small>}
    </div>
  )
}

function Color({
  label,
  value,
  change,
  note,
}: {
  label: string
  value: string
  change: (v: string) => void
  note?: ReactNode
}) {
  return (
    <ColorField label={label} value={value} change={change}>
      {note}
    </ColorField>
  )
}

// Report branding: organization default, optional complete override per website.
export function BrandModal({ close }: { close: () => void }) {
  const { t, site, data } = usePage()
  const query = useBrand()
  if (query.data)
    return (
      <BrandForm
        // Opened again right after saving, the form starts from the saved values.
        key={[query.data.organization?.version, query.data.site?.version].join()}
        state={query.data}
        close={close}
        fallback={
          data.directory?.organizations.find((o) => o.organizationId === site.organizationId)?.name ??
          site.domain
        }
      />
    )
  return (
    <Dialog title={t('rsBranding')} closeLabel={t('close')} close={close}>
      {query.isError ? (
        <Notice tone="red" title={t('notAvailable')} />
      ) : (
        <Loading label={t('loading')} />
      )}
    </Dialog>
  )
}

function BrandForm({
  state,
  close,
  fallback,
}: {
  state: BrandState
  close: () => void
  fallback: string
}) {
  const { t, site, data } = usePage()
  const api = deliveryApi(data.identity.session, site)
  const [scope, setScope] = useState<Scope>(state.site || !state.canManageOrg ? 'site' : 'org')
  const [inherit, setInherit] = useState(!state.site)
  const [taken, setTaken] = useState<'rbSuggested' | 'rbNothing' | 'rbUnread'>()
  const [draft, setDraft] = useState<Draft>(() => draftOf(state, state.site ? 'site' : 'org', fallback))
  const { run, pending, problem } = useCommand('report-brand')
  const set = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }))
  const { senderName, replyTo, ...brand } = draft
  const parsed = ReportBrand.safeParse(brand)
  const reply = replyTo.trim() ? MailAddress.safeParse(replyTo.trim()) : null
  const locked = scope === 'site' && inherit
  const allowed = scope === 'org' ? state.canManageOrg : state.canManageSite
  const accentText = contrastOnWhite(draft.accent) >= textContrast
  const primaryText = contrastOnWhite(draft.primary) >= textContrast
  const version = (scope === 'org' ? state.organization : state.site)?.version ?? 0
  const valid = locked || (parsed.success && (!reply || reply.success))
  function save() {
    run(
      () =>
        api.saveBrand({
          scope,
          version,
          brand: locked ? null : (parsed.data ?? null),
          senderName: locked ? null : senderName.trim() || null,
          replyTo: locked ? null : (reply?.data ?? null),
        }),
      close,
    )
  }
  function suggest() {
    run(api.suggestBrand, ({ reached, primary, accent, font, logoLight, logoDark }) => {
      set({
        ...(primary && { primary }),
        ...(accent && { accent }),
        ...(font && { font }),
        ...(logoLight && { logoLight }),
        ...(logoDark && { logoDark }),
      })
      const found = primary ?? accent ?? font ?? logoLight ?? logoDark
      setTaken(found ? 'rbSuggested' : reached ? 'rbNothing' : 'rbUnread')
    })
  }
  const shown = locked ? draftOf(state, 'org', fallback) : draft
  const preview = ReportBrand.safeParse({
    agency: shown.agency,
    initials: shown.initials,
    contact: shown.contact,
    footer: shown.footer,
    primary: shown.primary,
    accent: shown.accent,
    font: shown.font,
    logoLight: shown.logoLight,
    logoDark: shown.logoDark,
  })
  // Which step still holds something that cannot be saved.
  const fine = (...names: (keyof Brand)[]) =>
    locked || !parsed.error?.issues.some(({ path }) => names.some((name) => name === path[0]))
  const look = preview.success && (
    <div className="rs-brand-preview" aria-label={t('rpPreview')}>
      <BrandFrame
        className={'rs-mini-cover rp-font-' + preview.data.font}
        vars={brandStyle(preview.data)}
      >
        <BrandMark brand={preview.data} dark />
        <span className="rp-kicker">{t('rsThemeSeo')}</span>
        <strong>{site.domain}</strong>
        <small>{preview.data.contact ?? ''}</small>
      </BrandFrame>
      <BrandFrame
        className={'rs-mini-page rp-font-' + preview.data.font}
        vars={brandStyle(preview.data)}
      >
        <span className="rp-agency">
          <BrandMark brand={preview.data} />
          <strong>{preview.data.agency}</strong>
        </span>
        <h4>{t('rsChSummary')}</h4>
        <div className="rs-mini-tiles">
          <span />
          <span />
          <span />
        </div>
        <small>{preview.data.footer ?? ''}</small>
      </BrandFrame>
    </div>
  )
  const agency = {
    id: 'agency',
    label: t('rsStepAgency'),
    ready: fine('agency', 'initials', 'contact', 'footer') && (locked || !reply || reply.success),
    content: (
      <>
        <Segments<Scope>
          label={t('rsBrandScope')}
          value={scope}
          change={(next) => {
            setScope(next)
            setDraft(draftOf(state, next, fallback))
          }}
          options={[
            { value: 'org', label: t('rsBrandOrg') },
            { value: 'site', label: t('rsBrandSite') },
          ]}
        />
        {scope === 'site' && (
          <Check label={t('rsBrandInherit')} checked={inherit} change={setInherit} disabled={!allowed} />
        )}
        {locked ? (
          look
        ) : (
          <fieldset className="rs-brand-form" disabled={!allowed}>
            <Field
              type="text"
              label={t('rsAgency')}
              value={draft.agency}
              maxLength={120}
              change={(agency) => set({ agency })}
            />
            <Field
              type="text"
              label={t('rsInitials')}
              value={draft.initials}
              maxLength={3}
              change={(initials) => set({ initials })}
            />
            <Field
              type="text"
              optional
              label={t('rsContact')}
              value={draft.contact ?? ''}
              maxLength={240}
              change={(v) => set({ contact: v.trim() ? v : null })}
            />
            <Field
              type="text"
              optional
              label={t('rsFooter')}
              value={draft.footer ?? ''}
              maxLength={240}
              change={(v) => set({ footer: v.trim() ? v : null })}
            />
            <Field
              type="text"
              optional
              label={t('rsSenderName')}
              value={senderName}
              maxLength={120}
              change={(v) => set({ senderName: v })}
            />
            <Field
              type="email"
              optional
              label={t('rsReplyTo')}
              value={replyTo}
              change={(v) => set({ replyTo: v })}
            />
          </fieldset>
        )}
        {!locked && preview.success && (
          <div className="rs-mail-head">
            <strong>{senderName.trim() || preview.data.agency}</strong>
            <span>{t('rsMailSubject', { agency: preview.data.agency })}</span>
          </div>
        )}
        {locked && problem}
      </>
    ),
  }
  const design = {
    id: 'look',
    label: t('rsStepLook'),
    ready: fine('primary', 'accent', 'font', 'logoLight', 'logoDark'),
    content: (
      <div className="rs-brand-grid">
        <fieldset className="stack compact rs-brand-look" disabled={!allowed}>
          {allowed && (
            <Button icon="refresh" disabled={pending} onClick={suggest}>
              {t('rbSuggest')}
            </Button>
          )}
          {taken && (
            <p role="status" className="sub">
              {t(taken, { domain: site.domain })}
            </p>
          )}
          <div className="rs-pair">
            <Color
              label={t('rsPrimary')}
              value={draft.primary}
              change={(primary) => set({ primary })}
              note={!primaryText && <small className="rs-warn">{t('rsPrimaryLow')}</small>}
            />
            <Color
              label={t('rsAccent')}
              value={draft.accent}
              change={(accent) => set({ accent })}
              note={!accentText && <small className="sub">{t('rsAccentAreas')}</small>}
            />
          </div>
          <Segments<Brand['font']>
            label={t('rsFont')}
            value={draft.font}
            change={(font) => set({ font })}
            options={[
              { value: 'modern', label: t('rsFontModern') },
              { value: 'classic', label: t('rsFontClassic') },
              { value: 'technical', label: t('rsFontTechnical') },
            ]}
          />
          <div className="rs-pair">
            <Logo
              label={t('rsLogoLight')}
              value={draft.logoLight}
              change={(logoLight) => set({ logoLight })}
            />
            <Logo
              label={t('rsLogoDark')}
              value={draft.logoDark}
              change={(logoDark) => set({ logoDark })}
            />
          </div>
          {problem}
        </fieldset>
        {look}
      </div>
    ),
  }
  return (
    <StepDialog
      wide
      title={t('rsBranding')}
      closeLabel={t('close')}
      close={close}
      busy={pending}
      // What the organization set needs no steps of its own.
      steps={locked ? [agency] : [agency, design]}
      finish={{ label: t('save'), ready: valid && allowed, run: save }}
    />
  )
}
