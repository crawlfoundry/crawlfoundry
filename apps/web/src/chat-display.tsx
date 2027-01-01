import './display/frame.css'
import { useLayoutEffect, useRef, useState } from 'react'
import { z } from 'zod'
import type { ErrorCode } from '@crawlfoundry/contracts/errors'
import { usePage, type Search } from './context.ts'
import { isPlain } from './display/host.ts'
import type { Answer } from './display/spec.ts'
import { compactPath, rankingTable } from './paths.ts'

const names = z.enum([
  'ai',
  'audit',
  'domain',
  'keywords',
  'local',
  'page',
  'project',
  'purchase',
  'rankings',
  'report',
  'serp',
  'task',
])
const rpc = { jsonrpc: z.literal('2.0') }
const incoming = z.discriminatedUnion('method', [
  z.strictObject({
    ...rpc,
    id: z.int().positive(),
    method: z.literal('ui/initialize'),
    params: z.strictObject({
      protocolVersion: z.literal('2026-01-26'),
      appInfo: z.strictObject({ name: z.literal('crawl-foundry'), version: z.literal('1') }),
      appCapabilities: z.strictObject({ availableDisplayModes: z.tuple([z.literal('compact')]) }),
    }),
  }),
  z.strictObject({ ...rpc, method: z.literal('ui/notifications/initialized') }),
  z.strictObject({
    ...rpc,
    method: z.literal('ui/notifications/size-changed'),
    params: z.strictObject({ height: z.int().positive(), width: z.int().positive() }),
  }),
  z.strictObject({ ...rpc, method: z.literal('crawl-foundry/show-table') }),
])

type Ready = {
  state: 'ready'
  workspaceId: string
  name: z.infer<typeof names>
  answer: Answer
  filter?: NonNullable<Search['rkShow']>
}
export type ChatDisplayProps =
  | Ready
  | { state: 'loading' | 'empty' | 'denied' }
  | { state: 'error'; code: ErrorCode; requestId?: string }

function Status({
  state,
  reference,
}: {
  state: 'loading' | 'empty' | 'denied' | 'error' | 'timeout'
  reference?: string | undefined
}) {
  const { t } = usePage()
  const labels = {
    loading: 'chatDisplayLoading',
    empty: 'chatDisplayEmpty',
    denied: 'chatDisplayDenied',
    error: 'chatDisplayError',
    timeout: 'chatDisplayTimeout',
  } as const
  return (
    <div
      role={state === 'error' || state === 'timeout' ? 'alert' : 'status'}
      className="chat-display-status"
      data-state={state}
    >
      <div>
        {t(labels[state])}
        {reference && <p>{t('chatDisplayReference', { id: reference.slice(0, 8) })}</p>}
      </div>
    </div>
  )
}

export function ChatDisplay(props: ChatDisplayProps) {
  const { site } = usePage()
  if (props.state === 'error') {
    const denied = props.code === 'forbidden' || props.code === 'unauthorized'
    return <Status state={denied ? 'denied' : 'error'} reference={props.requestId} />
  }
  if (props.state !== 'ready') return <Status state={props.state} />
  const { name, workspaceId, answer } = props
  if (workspaceId !== site.workspaceId || (answer.site && answer.site.id !== workspaceId))
    return <Status state="denied" />
  if (!names.safeParse(name).success || !isPlain(answer.data)) return <Status state="error" />
  if (
    answer.missing?.some(
      ({ reason, fields }) =>
        (reason === 'not_shared' || reason === 'no_right') && fields.includes('data'),
    )
  )
    return <Status state="denied" />
  return <Frame key={workspaceId + name} {...props} />
}

function Frame({ name, answer, filter }: Ready) {
  const { t, dark, locale, path, search, go } = usePage()
  const frame = useRef<HTMLIFrameElement>(null)
  const [height, setHeight] = useState<number>()
  const [failed, setFailed] = useState(false)
  const target = name === 'rankings' && filter && rankingTable(path, search, filter)
  const current = useRef({ target, path, go, answer, locale, dark })
  const publish = useRef<(() => void) | undefined>(undefined)
  const table = !!target
  useLayoutEffect(() => {
    current.current = { target, path, go, answer, locale, dark }
  })
  useLayoutEffect(() => {
    publish.current?.()
  }, [answer, locale, dark, table])

  useLayoutEffect(() => {
    const element = frame.current
    if (!element || failed) return
    let phase: 'new' | 'starting' | 'ready' = 'new'
    const timer = window.setTimeout(() => setFailed(true), 10000)
    const post = (message: object) =>
      element.contentWindow?.postMessage({ jsonrpc: '2.0', ...message }, '*')
    const context = () => ({
      locale: current.current.locale,
      theme: current.current.dark ? 'dark' : 'light',
      displayMode: 'compact',
    })
    function listen(event: MessageEvent<unknown>) {
      if (event.source !== element?.contentWindow || event.origin !== 'null') return
      const checked = incoming.safeParse(event.data)
      if (!checked.success) return
      const message = checked.data
      if (phase === 'new' && message.method === 'ui/initialize') {
        phase = 'starting'
        post({
          id: message.id,
          result: {
            protocolVersion: message.params.protocolVersion,
            hostCapabilities: {},
            hostContext: context(),
          },
        })
      } else if (phase === 'starting' && message.method === 'ui/notifications/initialized') {
        phase = 'ready'
        publish.current = () => {
          const { target, answer } = current.current
          post({ method: 'ui/notifications/host-context-changed', params: context() })
          post({ method: 'ui/notifications/tool-input', params: { arguments: { table: !!target } } })
          post({ method: 'ui/notifications/tool-result', params: { structuredContent: answer } })
        }
        publish.current()
      } else if (phase === 'ready' && message.method === 'ui/notifications/size-changed') {
        window.clearTimeout(timer)
        setHeight(Math.min(420, message.params.height))
      } else if (phase === 'ready' && message.method === 'crawl-foundry/show-table') {
        const { target, path, go } = current.current
        if (target) go(path, target)
      }
    }
    window.addEventListener('message', listen)
    return () => {
      publish.current = undefined
      window.clearTimeout(timer)
      window.removeEventListener('message', listen)
    }
  }, [failed])
  if (failed) return <Status state="timeout" />
  return (
    <div className="chat-display">
      {!height && <Status state="loading" />}
      <iframe
        ref={frame}
        title={t('chatDisplayTitle')}
        src={compactPath(name)}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        height={height}
      />
    </div>
  )
}
