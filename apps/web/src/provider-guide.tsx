import { useState, type ReactNode } from 'react'
import {
  Check,
  GuideFacts,
  GuideQuiet,
  GuideRecap,
  GuideResult,
  LinkPicture,
  type GuideFact,
  type SymbolName,
} from '@crawlfoundry/ui'
import { Form } from './form-dialog.tsx'
import type { useGuideFields } from './guide-fields.tsx'
import { Guide, type GuideRest, type GuideStep } from './guide-flow.tsx'
import { press, say } from './guide-say.tsx'
import type { Label } from './messages.ts'
import { refused } from './payment-board.ts'
import type { ProviderAccess } from './provider-setup.tsx'

export type ProviderGuideProps = {
  access: ProviderAccess
  sheet?: number | undefined
  turn?: ((sheet: number | undefined) => void) | undefined
  // Opens the pages of this step at once.
  first?: string | undefined
  close: () => void
}
export type ProviderFact = GuideFact & { act?: boolean }

// The window of one account of the installation. The provider brings its pages.
export function ProviderGuide({
  access,
  icon,
  title,
  steps,
  facts,
  done,
  off,
  notice,
  sheet,
  turn,
  first,
  close,
}: ProviderGuideProps & {
  icon: SymbolName
  title: string
  // Gets how to remove the access.
  steps: (changing: string | undefined, remove: () => void) => readonly GuideStep[]
  // What applies. Those with `act` open the pages of the step with the same ID.
  facts: readonly ProviderFact[]
  done: { title: string; why: string }
  // What is missing without it. An account with limits can also rest.
  off: { why: Label; rests: boolean }
  // Something that keeps the whole installation from using it.
  notice?: ReactNode
}) {
  const { t, name, keyed, on, item, problem, proof, verify } = access
  const [stopping, setStopping] = useState<'off' | 'remove'>()
  const busy = proof === 'busy'
  const answer = typeof proof === 'object' ? proof : problem
  // The account itself still keeps it from working.
  const late = !!problem
  // A service of the installation that is missing keeps it from working just as well.
  const still = late || !!notice
  const picture = <LinkPicture icon={icon} state={still ? 'late' : 'ok'} />
  const result = (
    <GuideResult state={busy ? 'busy' : (answer?.state ?? 'open')}>
      {busy ? t('gdAsking', { name }) : answer?.say}
    </GuideResult>
  )
  const look = { label: t('gdCheckNow'), run: verify, busy }
  const end: GuideRest = {
    title: still ? t('gvNotYet', { name }) : done.title,
    why: still ? t('gvStoredAll') : done.why,
    picture,
    body: (
      <>
        <GuideRecap facts={facts} />
        {late && result}
        {notice}
      </>
    ),
    ...(late && {
      left: <GuideQuiet label={t('payFinish')} run={close} />,
      main: { ...look, primary: true },
    }),
  }
  const overview = (open: (step: string) => void): GuideRest => ({
    title: still ? t('gvNotYet', { name }) : off.rests ? t('gdConnected', { name: title }) : done.title,
    why: t('gvForAll'),
    picture,
    body: (
      <>
        <GuideFacts
          facts={facts.map(({ act, ...fact }) => ({
            ...fact,
            ...(act && {
              action: (
                <GuideQuiet
                  label={t('gdChange')}
                  about={`${fact.label}: ${t('gdChange')}`}
                  run={() => open(fact.id)}
                />
              ),
            }),
          }))}
        />
        {result}
        {notice}
      </>
    ),
    left: (
      <GuideQuiet
        label={t(off.rests ? 'payDisable' : 'gdRemove')}
        run={() => setStopping(off.rests ? 'off' : 'remove')}
      />
    ),
    main: { ...look, primary: late },
  })
  return (
    <>
      <Guide
        name={title}
        steps={(changing) => steps(changing, () => setStopping('remove'))}
        end={end}
        overview={overview}
        settled={!!item && keyed && (!off.rests || on)}
        first={first}
        // A stored key that does not count yet shows its reason right away.
        sheet={sheet ?? (item && !keyed ? 2 : 1)}
        {...(turn && { turn })}
        close={close}
      />
      {stopping && (
        <Stop
          access={access}
          title={title}
          why={off.why}
          remove={stopping === 'remove'}
          close={() => setStopping(undefined)}
          gone={close}
        />
      )}
    </>
  )
}

// Switching off keeps the access and sets its limits to zero. Removing deletes the key.
function Stop({
  access: { t, name, rest, remove: forget },
  title,
  why,
  remove: only,
  close,
  gone,
}: {
  access: ProviderAccess
  title: string
  why: Label
  remove: boolean
  close: () => void
  gone: () => void
}) {
  const [remove, setRemove] = useState(only)
  return (
    <Form
      title={t(only ? 'gdRemoveTitle' : 'gdOffTitle', { name: title })}
      label={t(remove ? 'gdRemove' : 'payDisable')}
      ready
      close={close}
      run={() => (remove ? forget() : rest()).then(gone)}
      failure={refused}
    >
      <p className="sub">
        {t(why, { name })} {t(remove ? 'gvRemoveKeeps' : 'gvOffKeeps')}
      </p>
      {!only && <Check label={t('gdOffRemove')} checked={remove} change={setRemove} />}
    </Form>
  )
}

// The page with the key of a provider, together with what the server says about the stored one.
export function keyPageOf(
  { t, name, item, problem, keyed }: ProviderAccess,
  fields: ReturnType<typeof useGuideFields>,
  {
    changing,
    hint,
    checking = t('gdAsking', { name }),
    remove,
  }: { changing: boolean; hint: ReactNode; checking?: string; remove: () => void },
) {
  const slots = { remove: press(remove) }
  return fields.page({
    hint: changing && item?.hint ? say(t('gdKeyNow', { hint: item.hint }), slots) : hint,
    checking,
    known: changing
      ? undefined
      : (problem ??
        (keyed
          ? { state: 'ok', say: say(t('gdKeyStored', { fits: t('gvFits') }), slots) }
          : // Taken over from a file, nobody has asked the provider yet.
            item && { state: 'late', say: t('gvUnchecked'), again: 'check' })),
  })
}
