import './admin-market.css'
import { useState } from 'react'
import { Button, Check, Field } from '@crawlfoundry/ui'
import { useWords } from './context.ts'
import { CopyButton } from './program-copy.tsx'
import { ProviderLink } from './provider-link.tsx'
import { providerLinks } from './provider-links.ts'

type Supplier = 'dataforseo' | 'seranking'

// This transfer has no HTTP endpoint, browser persistence, or access to the old profile.
export function AccessTransfer({
  channel,
  supplier,
}: {
  channel: 'cloud' | 'connect'
  supplier: Supplier
}) {
  const { t } = useWords()
  const [shared, setShared] = useState(supplier === 'dataforseo')
  const [code, setCode] = useState('')
  const [login, setLogin] = useState('')
  const [secret, setSecret] = useState('')
  const [answer, setAnswer] = useState('')
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const ranking = supplier === 'seranking'
  const command =
    'node cf.mjs supplier-access --directory "$PROFILE" --channel ' +
    (shared ? 'shared' : channel) +
    ' --supplier ' +
    supplier
  async function seal() {
    setFailed(false)
    setBusy(true)
    try {
      const prefix = (shared ? 'shared' : channel) + '.' + supplier + '.'
      const key = code.slice(prefix.length)
      if (
        !code.startsWith(prefix) ||
        !/^[a-zA-Z0-9+/]{122}==$/.test(key) ||
        !(ranking
          ? /^[!-~]{16,512}$/.test(secret)
          : /^[!-9;-~]+$/.test(login) && /^[!-~]+$/.test(secret))
      )
        throw Error()
      const { CompactEncrypt, importSPKI } = await import('jose')
      const recipient = await importSPKI(
        '-----BEGIN PUBLIC KEY-----\n' + key + '\n-----END PUBLIC KEY-----',
        'ECDH-ES',
      )
      const account = ranking ? { account: login, apiKey: secret } : { login, password: secret }
      const message = new TextEncoder().encode(JSON.stringify({ code, account }))
      const result = await new CompactEncrypt(message)
        .setProtectedHeader({ alg: 'ECDH-ES', enc: 'A256GCM' })
        .encrypt(recipient)
      setAnswer(result)
      setLogin('')
      setCode('')
    } catch {
      setFailed(true)
    } finally {
      setSecret('')
      setBusy(false)
    }
  }
  if (answer)
    return (
      <div className="stack compact">
        <p>{t('adAccessBack')}</p>
        <div className="ad-command">
          <code className="ad-transfer" title={answer}>
            {answer}
          </code>
          <CopyButton text={answer} t={t} label="adAccessCopy" />
        </div>
      </div>
    )
  return (
    <div className="stack compact">
      {supplier === 'dataforseo' && (
        <Check
          label={t('adAccessShared')}
          checked={shared}
          disabled={busy}
          change={(value) => {
            setCode('')
            setLogin('')
            setSecret('')
            setFailed(false)
            setShared(value)
          }}
        />
      )}
      {shared && <p>{t('adAccessSharedInfo')}</p>}
      <p>{t('adAccessLocal')}</p>
      <div className="ad-command">
        <code className="ad-transfer" title={command}>
          {command}
        </code>
        <CopyButton text={command} t={t} />
      </div>
      <Field
        type="text"
        label={t('adAccessCode')}
        autoComplete="off"
        maxLength={170}
        value={code}
        change={setCode}
      />
      <div className="ad-login">
        <Field
          type="text"
          label={t(ranking ? 'adAccessAccount' : 'prvLogin')}
          autoComplete="off"
          maxLength={ranking ? 200 : 320}
          value={login}
          change={setLogin}
        />
        <Field
          type="password"
          label={t(ranking ? 'adAccessKey' : 'prvPassword')}
          name="provider-secret"
          autoComplete="new-password"
          maxLength={ranking ? 512 : 1024}
          value={secret}
          change={setSecret}
        />
      </div>
      {ranking ? (
        <ProviderLink t={t} to={providerLinks.seranking} page="key" />
      ) : (
        <ProviderLink t={t} to={providerLinks.dataforseo} page="access" />
      )}
      {failed && <p role="alert">{t('adAccessFailed')}</p>}
      <Button
        variant="primary"
        disabled={busy || !code || !login.trim() || !secret}
        onClick={() => {
          seal().catch(() => setFailed(true))
        }}
      >
        {t('adAccessSeal')}
      </Button>
    </div>
  )
}
