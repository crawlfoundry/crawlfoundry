import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { LocalEndpoint, LocalSetting, type LocalChange } from '@crawlfoundry/contracts/chat'
import { Check, Field } from '@crawlfoundry/ui'
import type { z } from 'zod'
import { read, RequestError } from './api.ts'
import { useSessionPage } from './context.ts'
import { docsLink } from './docs-links.ts'
import { Form } from './form-dialog.tsx'
import { providersApi } from './provider-store.ts'

// A model beside the installation answers questions about websites. The server checks it before
// it is stored, so a stored one works.

const key = 'local-chat'
export function useLocalChat(enabled = true) {
  const { session } = useSessionPage().data.identity
  return useQuery({
    enabled,
    queryKey: [key, session],
    queryFn: ({ signal }) =>
      read(
        providersApi[key].$get({}, { headers: { 'X-Crawl-Session': session }, init: { signal } }),
        LocalSetting,
      ),
    retry: false,
  })
}

export function LocalChatSetUp({ close }: { close: () => void }) {
  const { data } = useLocalChat()
  return data ? <Window key={data.version} setting={data} close={close} /> : null
}

function Window({ setting, close }: { setting: z.infer<typeof LocalSetting>; close: () => void }) {
  const { t, locale, data } = useSessionPage()
  const cache = useQueryClient()
  const { session } = data.identity
  const { endpoint, version } = setting
  const [on, use] = useState(true)
  const [host, setHost] = useState(endpoint?.host ?? '127.0.0.1')
  const [port, setPort] = useState(String(endpoint?.port ?? 11434))
  const [model, setModel] = useState(endpoint?.model ?? '')
  const wish = LocalEndpoint.safeParse({
    ...{ host: host.trim(), port: Number(port), model: model.trim() },
  })
  const save = async (change: LocalChange) => {
    const stored = await read(
      providersApi[key].$post({ json: change }, { headers: { 'X-Crawl-Session': session } }),
      LocalSetting,
    )
    cache.setQueryData([key, session], stored)
    await cache.invalidateQueries({ queryKey: ['chat-tiers', session] })
    await cache.invalidateQueries({ queryKey: ['chat-options'] })
  }
  return (
    <Form
      title={t('chatLocal')}
      label={t(on ? 'chatLocalSave' : 'save')}
      ready={!on || wish.success}
      close={close}
      run={() => save({ version, endpoint: on && wish.success ? wish.data : null })}
      failure={(error) =>
        error instanceof RequestError && error.code === 'not_configured' ? 'chatLocalFailed' : undefined
      }
    >
      <p className="sub">
        {setting.contextTokens
          ? t('chatLocalKnown', { tokens: setting.contextTokens.toLocaleString(locale) })
          : t('chatLocalText')}
      </p>
      {endpoint && <Check label={t('chatLocalOn')} checked={on} change={use} />}
      <div className="local-chat-address">
        <Field
          type="text"
          label={t('chatLocalHost')}
          value={host}
          change={setHost}
          disabled={!on}
          maxLength={15}
        />
        <Field
          type="text"
          label={t('chatLocalPort')}
          inputMode="numeric"
          value={port}
          change={setPort}
          disabled={!on}
          maxLength={5}
        />
      </div>
      <Field
        type="text"
        label={t('chatLocalModel')}
        placeholder="qwen3:14b"
        value={model}
        change={setModel}
        disabled={!on}
        maxLength={200}
      />
      <a
        className="btn link local-chat-guide"
        href={docsLink('localChat', locale)}
        target="_blank"
        rel="noreferrer"
      >
        {t('syGuide')}
      </a>
    </Form>
  )
}
