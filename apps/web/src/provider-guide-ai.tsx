import type { ReactNode } from 'react'
import { ProviderModelList, type AiProviderKind } from '@crawlfoundry/contracts/provider-settings'
import { Sketch, SketchBox, SketchGroup, SketchHead, SketchPush } from '@crawlfoundry/ui'
import { read } from './api.ts'
import { useGuideFields, type GuideAnswer } from './guide-fields.tsx'
import type { GuidePage, GuideTask } from './guide-flow.tsx'
import { Give, say } from './guide-say.tsx'
import type { Label, Translate } from './messages.ts'
import { keyPageOf, ProviderGuide, type ProviderGuideProps } from './provider-guide.tsx'
import { useModelPage } from './provider-guide-models.tsx'
import { providerNames, providersApi } from './provider-store.ts'

const app = 'Crawl Foundry'
type Way = {
  // The start of every key, where the provider keeps to one.
  prefix?: string
  // Instructions two and three of the first page and where they are at the provider.
  todo: (t: Translate, name: ReactNode) => readonly GuideTask[]
  picture: (t: Translate, first: number) => ReactNode
  // Below the heading of the page with the field.
  why: Label
}
const once = 'gvKeyOnce'
const ways: Record<AiProviderKind, Way> = {
  openrouter: {
    prefix: 'sk-or-v1-',
    todo: (t, name) => [say(t('gvRouterCreate'), { name }), t('gvRouterLimit')],
    picture: (_, first) => (
      <>
        <SketchGroup n={first + 1}>
          <SketchBox label="Name" value={app} />
        </SketchGroup>
        <SketchGroup n={first + 2}>
          <SketchBox label="Credit limit" value="" />
        </SketchGroup>
      </>
    ),
    why: 'gvRouterWhy',
  },
  openai: {
    prefix: 'sk-',
    todo: (t, name) => [say(t('gvOpenaiCreate')), say(t('gvOpenaiName'), { name })],
    picture: (_, first) => (
      <>
        <SketchHead title="API keys">
          <SketchPush n={first + 1}>Create new secret key</SketchPush>
        </SketchHead>
        <SketchGroup n={first + 2}>
          <SketchBox label="Name" value={app} />
          <SketchBox label="Permissions" value="All" />
        </SketchGroup>
      </>
    ),
    why: once,
  },
  anthropic: {
    prefix: 'sk-ant-',
    todo: (t, name) => [say(t('gvAnthropicCreate')), say(t('gvNameIt'), { name })],
    picture: (_, first) => (
      <>
        <SketchHead title="API keys">
          <SketchPush n={first + 1}>Create key</SketchPush>
        </SketchHead>
        <SketchGroup n={first + 2}>
          <SketchBox label="Name" value={app} />
        </SketchGroup>
      </>
    ),
    why: once,
  },
  gemini: {
    todo: (t) => [say(t('gvGeminiCreate')), t('gvGeminiProject')],
    picture: (t, first) => (
      <>
        <SketchHead title="API Keys">
          <SketchPush n={first + 1}>Create API key</SketchPush>
        </SketchHead>
        <SketchGroup n={first + 2}>
          <SketchBox label={t('gvProject')} value={app} />
        </SketchGroup>
      </>
    ),
    why: 'gvGeminiWait',
  },
  perplexity: {
    prefix: 'pplx-',
    todo: (t) => [say(t('gvPerplexityOpen')), say(t('gvPerplexityCreate'))],
    picture: (_, first) => (
      <>
        <SketchGroup n={first + 1}>
          <strong>API Keys</strong>
        </SketchGroup>
        <SketchHead title="API Keys">
          <SketchPush n={first + 2}>Generate API Key</SketchPush>
        </SketchHead>
      </>
    ),
    why: once,
  },
}

// A provider of AI answers: its key first, then which of its models may answer.
export function AiGuide(props: ProviderGuideProps) {
  const { access } = props
  const { t, name, host, address, item, headers, save, test, keyed, keyFact } = access
  const kind = access.kind as AiProviderKind
  const way = ways[kind]
  const title = t(providerNames[kind])
  const models = useModelPage(access)
  // The list of models came along with the key.
  async function counted(answer: GuideAnswer): Promise<GuideAnswer> {
    if (answer.state !== 'ok') return answer
    const list = await read(
      providersApi.models.$get({ query: { kind } }, { headers }),
      ProviderModelList,
    ).catch(() => undefined)
    const count = list?.models.filter((row) => row.state !== 'gone').length
    return count ? { ...answer, say: t('gvFitsModels', { count }) } : answer
  }
  const fields = useGuideFields(
    [
      {
        id: 'key',
        label: t('gdKeyHere'),
        ...(way.prefix && { prefix: way.prefix }),
        stored: item?.hint,
      },
    ],
    async ({ key }) => counted(await (key ? save({}, key) : test())),
  )
  const pagesOf = (changing: boolean, remove: () => void): GuidePage[] => [
    {
      title: t('gvKeyAt', { name }),
      why: t('gvPaysDirect', { name }),
      todo: [
        { open: t('gvOpen', { name }), href: address },
        ...way.todo(t, <Give key="name" value={app} />),
      ],
      picture: (first) => (
        <Sketch host={host} first={first}>
          {way.picture(t, first)}
        </Sketch>
      ),
    },
    {
      ...keyPageOf(access, fields, {
        changing,
        remove,
        hint: way.prefix ? t('gdStartsWith', { prefix: way.prefix }) : t('gvFree'),
      }),
      title: t('gvKeyPaste'),
      why: t(way.why, { name }),
      todo: [t('gdKeyCopy')],
      picture: (first) => (
        <Sketch host={host}>
          <SketchHead title="API Keys" />
          <SketchGroup n={first}>
            <SketchBox label={app} value={(way.prefix ?? '') + '••••••••••••'} copy />
          </SketchGroup>
        </Sketch>
      ),
    },
  ]
  const facts = [
    { ...keyFact, act: true },
    { id: 'models', label: t('gvModels'), value: models.fact, act: true },
  ]
  return (
    <ProviderGuide
      {...props}
      icon="bot"
      title={title}
      steps={(changing, remove) => [
        {
          id: 'key',
          label: t('payKey'),
          done: keyed && changing !== 'key',
          pages: pagesOf(changing === 'key', remove),
        },
        {
          id: 'models',
          label: t('gvModels'),
          done: models.done && changing !== 'models',
          pages: [models.page(changing === 'models')],
        },
      ]}
      facts={facts}
      done={{
        title: t('gvAiDone', { name: title }),
        why: t(kind === 'openrouter' ? 'gvAiDoneRouter' : 'gvAiDoneWhy'),
      }}
      off={{ why: 'gvOffAi', rests: true }}
    />
  )
}
