import { useState } from 'react'
import {
  ChoiceRows,
  GuideResult,
  LinkPicture,
  Sketch,
  SketchBox,
  SketchCard,
  SketchGroup,
  SketchHead,
  SketchPush,
} from '@crawlfoundry/ui'
import { useGuideFields, type GuideAnswer } from './guide-fields.tsx'
import type { GuidePage } from './guide-flow.tsx'
import { Sheet } from './guide-pictures.tsx'
import { say } from './guide-say.tsx'
import { keyPageOf, ProviderGuide, type ProviderGuideProps } from './provider-guide.tsx'
import { providerLinks } from './provider-links.ts'
import { providerNames, storedDraft } from './provider-store.ts'

// How fast websites load for people with Chrome: one free key of Google for all of them.
export function CruxGuide(props: ProviderGuideProps) {
  const { access } = props
  const { t, name, host, item, save, test, keyed, keyFact } = access
  const pages = providerLinks.crux
  const fields = useGuideFields([{ id: 'key', label: t('gdKeyHere'), stored: item?.hint }], ({ key }) =>
    key ? save({}, key) : test(),
  )
  const pagesOf = (changing: boolean, remove: () => void): GuidePage[] => [
    {
      title: t('gvCruxTitle'),
      why: t('gvCruxWhy'),
      todo: [{ open: t('gvOpen', { name }), href: pages.speedApi }, say(t('gvCruxEnable'))],
      picture: (first) => (
        <Sketch host={host} first={first}>
          <SketchCard>
            <SketchHead title="Chrome UX Report API" />
            <SketchPush n={first + 1}>{t('gvCruxEnableWord')}</SketchPush>
          </SketchCard>
        </Sketch>
      ),
    },
    {
      ...keyPageOf(access, fields, { changing, remove, hint: t('gvFree') }),
      title: t('gvKeyAt', { name }),
      why: t('gvCruxKeyWhy'),
      todo: [{ open: t('gvCruxOpen'), href: pages.key }, say(t('gvCruxCreate')), t('gdKeyCopy')],
      picture: (first) => (
        <Sketch host={host} first={first}>
          <SketchPush n={first + 1} icon="plus">
            {t('gvCruxCreateWord')}
          </SketchPush>
          <SketchGroup n={first + 2}>
            <SketchBox label="API key" value="••••••••••••" copy />
          </SketchGroup>
        </Sketch>
      ),
    },
  ]
  return (
    <ProviderGuide
      {...props}
      icon="activity"
      title={t(providerNames.crux)}
      steps={(changing, remove) => [
        {
          id: 'key',
          label: t('payKey'),
          done: keyed && !changing,
          pages: pagesOf(!!changing, remove),
        },
      ]}
      facts={[{ ...keyFact, act: true }]}
      done={{ title: t('gvCruxDone'), why: t('gvCruxDoneWhy') }}
      off={{ why: 'gvOffFree', rests: false }}
    />
  )
}

// The server takes no shorter one (AutocompleteConfig).
const shortestToken = 32

// Suggestions while typing: straight from Google or through a gateway of one's own.
export function IdeasGuide(props: ProviderGuideProps) {
  const { access } = props
  const { t, item, save, test, keyed, dated } = access
  const stored = storedDraft('autocomplete', item)
  const [choice, setChoice] = useState<'direct' | 'gateway'>()
  const [answer, setAnswer] = useState<GuideAnswer>()
  const mode = choice ?? stored.mode
  const fields = useGuideFields(
    [
      {
        id: 'address',
        label: t('gvAddress'),
        secret: false,
        keep: true,
        stored: stored.address || undefined,
      },
      { id: 'key', label: t('gvToken'), stored: item?.hint },
    ],
    async ({ address = '', key }) => {
      if (!key) return test()
      if (key.length < shortestToken)
        return { state: 'bad', say: <strong>{t('gvTokenShort')}</strong>, again: 'paste' }
      return save({ mode: 'gateway', address }, key)
    },
  )
  async function direct() {
    // Whoever keeps the source asks it again, which costs nothing.
    const result = await (item && stored.mode === 'direct' ? test() : save({ mode: 'direct' }))
    setAnswer(result.state === 'ok' ? undefined : result)
    if (result.state === 'ok') setChoice(undefined)
    return result.state === 'ok'
  }
  const pagesOf = (changing: boolean, remove: () => void): GuidePage[] => [
    {
      title: t('gvIdeasTitle'),
      why: t('gvIdeasWhy'),
      changed: t('gvIdeasNow'),
      entered: choice !== undefined && choice !== stored.mode,
      ...(mode === 'direct' && {
        before: { label: t(changing ? 'gvApply' : 'gdSwitchOn'), run: direct },
      }),
      picture: () => (
        <Sheet title={t('gvIdeasSearch')}>
          <ul className="guide-ideas">
            {t('gvIdeasShown')
              .split('|')
              .map((idea) => (
                <li key={idea}>{idea}</li>
              ))}
          </ul>
        </Sheet>
      ),
      body: () => (
        <>
          <ChoiceRows
            legend={t('gvIdeasTitle')}
            value={mode}
            options={[
              { value: 'direct', title: t('gvIdeasDirect'), note: t('gvIdeasDirectNote') },
              { value: 'gateway', title: t('gvIdeasGateway'), note: t('gvIdeasGatewayNote') },
            ]}
            change={(next) => {
              setChoice(next === 'gateway' ? next : 'direct')
              setAnswer(undefined)
            }}
          />
          {answer && <GuideResult state={answer.state}>{answer.say}</GuideResult>}
        </>
      ),
    },
    ...(mode === 'gateway'
      ? [
          {
            ...keyPageOf(access, fields, {
              changing: changing || stored.mode !== 'gateway',
              remove,
              hint: t('gvGatewayHint'),
              checking: t('gvAskingGateway'),
            }),
            title: t('gvGatewayTitle'),
            why: t('gvGatewayWhy'),
            picture: () => (
              <LinkPicture icon="layers" state={keyed && stored.mode === 'gateway' ? 'ok' : 'open'} />
            ),
          },
        ]
      : []),
  ]
  return (
    <ProviderGuide
      {...props}
      icon="search"
      title={t(providerNames.autocomplete)}
      steps={(changing, remove) => [
        {
          id: 'key',
          label: t('gvSource'),
          done: keyed && !changing,
          pages: pagesOf(!!changing, remove),
        },
      ]}
      facts={[
        {
          id: 'key',
          label: t('gvSource'),
          value: dated(t(stored.mode === 'gateway' ? 'gvIdeasGateway' : 'gvIdeasDirect')),
          state: access.problem ? 'late' : 'ok',
          act: true,
        },
      ]}
      done={{ title: t('gvIdeasDone'), why: t('gvIdeasDoneWhy') }}
      off={{ why: 'gvOffFree', rests: false }}
    />
  )
}
