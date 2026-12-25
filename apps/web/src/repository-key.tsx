import { useState } from 'react'
import { PreviewSecret, type GithubAccounts } from '@crawlfoundry/contracts/repository'
import { Button, Field, Icon } from '@crawlfoundry/ui'
import { useSessionPage } from './context.ts'
import { useCommand } from './evidence.tsx'
import { useRepositoryCommands, type Place } from './repository-api.ts'
import { Frame } from './repository-dialogs.tsx'
import { vercelSettings, vercelSteps } from './repository-messages.ts'

export type ConnectedSite = GithubAccounts['accounts'][number]['sites'][number]
type Part = { place: Place; site: ConnectedSite; close: () => void }

// The key of a protected preview, with the way at Vercel next to the field.
export function PreviewKey({ place, site, close }: Part) {
  const { t } = useSessionPage()
  const { protect } = useRepositoryCommands(place)
  const command = useCommand('repository-key')
  const [text, type] = useState('')
  const [refused, refuse] = useState(false)
  const { domain } = place
  // Decided once: the list behind the window learns of the new key first.
  const [again] = useState(site.preview?.saved === true)
  const secret = PreviewSecret.safeParse(text.trim())
  const save = () =>
    secret.success &&
    command.run(
      () => protect(site.repositoryId, secret.data),
      (state) => (state === 'refused' ? refuse(true) : close()),
    )
  return (
    <Frame
      title={t(again ? 'gkKeyTitleNew' : 'gkKeyTitle', { domain })}
      command={command}
      close={close}
      back={close}
      more={
        <a className="btn link" href={vercelSettings} target="_blank" rel="noreferrer">
          <Icon name="external" />
          {t('gkVercelOpen')}
        </a>
      }
      actions={
        <Button
          variant="primary"
          icon={command.busy ? 'loading' : 'check'}
          disabled={command.busy || !secret.success}
          onClick={save}
        >
          {t(command.busy ? 'gkKeyChecking' : 'gkKeySave')}
        </Button>
      }
    >
      <div className="gk-guide">
        <ol className="gk-path" aria-label={t('gkVercelWay')}>
          {vercelSteps.map((step) => (
            <li key={step}>{t(step, { domain })}</li>
          ))}
        </ol>
        <div className="gk-key">
          <p>{t(again ? 'gkKeyNow' : 'gkKeyWhy')}</p>
          <Field
            type="password"
            name="preview-key"
            autoComplete="new-password"
            label={t(again ? 'gkKeyLabelNew' : 'gkKeyLabel')}
            value={text}
            change={(value) => {
              type(value)
              refuse(false)
            }}
            disabled={command.busy}
            maxLength={140}
          />
          {refused && !command.busy ? (
            <p className="gh-info" data-tone="bad" role="alert">
              {t('gkKeyRefused')}
            </p>
          ) : (
            <p className="sub">{t('gkKeyHidden')}</p>
          )}
        </div>
      </div>
    </Frame>
  )
}

export function RemoveKey({ place, site, close }: Part) {
  const { t } = useSessionPage()
  const { protect } = useRepositoryCommands(place)
  const command = useCommand('repository-key-remove')
  const { domain } = place
  return (
    <Frame
      title={t('gkKeyRemoveTitle', { domain })}
      command={command}
      close={close}
      back={close}
      actions={
        <Button
          className="danger"
          icon={command.busy ? 'loading' : 'trash'}
          disabled={command.busy}
          onClick={() => command.run(() => protect(site.repositoryId, null), close)}
        >
          {t('gkKeyRemoveGo')}
        </Button>
      }
    >
      <p>{t('gkKeyRemoveText', { domain })}</p>
    </Frame>
  )
}
