import { useRef, useState, type FormEvent, type ReactNode } from 'react'
import {
  Button,
  GuideEntry,
  GuideField,
  GuideFields,
  GuideResult,
  type GuideState,
} from '@crawlfoundry/ui'
import { errorLabel } from './api.ts'
import { useWords } from './context.ts'

// What the server answered about the entered values.
export type GuideAnswer = {
  // late: stored, and something else is still missing.
  state: 'ok' | 'bad' | 'late'
  say: ReactNode
  // Whether the same value is worth another look or a new one has to come.
  again?: 'check' | 'paste'
  // The field it is about. Without it the last one.
  at?: string | undefined
  // The reason of the server, for the picture beside it.
  reason?: string | null | undefined
}
export type GuideInput = {
  id: string
  // Also the text in the empty field.
  label: string
  secret?: boolean
  // The start of every key of this provider, shown before the hidden rest.
  prefix?: string
  // The end of the stored value.
  stored?: string | null | undefined
  // Left empty, the stored value stays. Only for one that is no secret.
  keep?: boolean
  // The name stands above the field, for a value that is already filled in.
  named?: boolean
}
type Values = Record<string, string>
// Nobody types that much at once: it was pasted, dropped or filled in.
function atOnce({ nativeEvent }: FormEvent) {
  if (!(nativeEvent instanceof InputEvent) || !nativeEvent.inputType) return true
  const { inputType, data } = nativeEvent
  return (
    /^insert(FromPaste|FromDrop|ReplacementText)$/.test(inputType) ||
    (inputType === 'insertText' && (data?.length ?? 0) > 7)
  )
}
const hidden = (prefix = '', end = '') => prefix + '••••••••' + end

// Fields whose values are checked as soon as all of them are pasted. They live in memory only and
// leave it once the server has stored them.
export function useGuideFields(
  inputs: readonly GuideInput[],
  check: (values: Values) => Promise<GuideAnswer>,
) {
  const { t } = useWords()
  const [values, setValues] = useState<Values>({})
  const [busy, setBusy] = useState(false)
  const [answer, setAnswer] = useState<GuideAnswer>()
  const [ends, setEnds] = useState<Values>({})
  // The browser did not hand over the clipboard.
  const [refused, setRefused] = useState(false)
  const running = useRef(false)
  const last = useRef<Values>({})
  const nodes = useRef(new Map<string, HTMLInputElement>())
  const missing = (all: Values) =>
    inputs.find(({ id, keep, stored }) => !all[id]?.trim() && !(keep && stored))
  const filled = (all: Values) => !missing(all)
  const entered = Object.values(values).some(Boolean)

  function run(all: Values) {
    if (running.current) return
    running.current = true
    last.current = all
    setBusy(true)
    setAnswer(undefined)
    setRefused(false)
    const clean = Object.fromEntries(
      inputs.map(({ id, keep, stored }) => [id, all[id]?.trim() || (keep && stored) || '']),
    )
    check(clean)
      .catch((error: unknown): GuideAnswer => ({
        state: 'bad',
        say: <strong>{t(errorLabel(error))}</strong>,
        again: 'check',
      }))
      .then((result) => {
        setAnswer(result)
        if (result.state !== 'bad') {
          setEnds(
            Object.fromEntries(
              inputs.map(({ id, secret = true }) => [
                id,
                (secret ? clean[id]?.slice(-4) : clean[id]) ?? '',
              ]),
            ),
          )
          setValues({})
        }
      })
      .finally(() => {
        running.current = false
        setBusy(false)
      })
      .catch(() => undefined)
  }
  function take(id: string, value: string, whole: boolean) {
    const all = { ...values, [id]: value }
    setValues(all)
    setAnswer(undefined)
    setRefused(false)
    if (!whole || !value.trim()) return
    const empty = missing(all)
    if (empty) nodes.current.get(empty.id)?.focus()
    else run(all)
  }
  function paste(id: string) {
    const instead = () => {
      setRefused(true)
      nodes.current.get(id)?.focus()
    }
    if (!navigator.clipboard?.readText) return instead()
    navigator.clipboard
      .readText()
      .then((text) => {
        if (!text.trim()) return instead()
        take(id, text.trim(), true)
      })
      .catch(instead)
  }

  return {
    entered,
    reason: answer?.reason,
    // Asks once more about the same values, such as after somebody agreed to what follows.
    retry: () => run(last.current),
    checkStored: () => run({}),
    // Starts again with what is stored.
    reset() {
      setValues({})
      setEnds({})
      setAnswer(undefined)
      setRefused(false)
    },
    // What a page takes over. `known` is what the server says without a new value.
    page({
      hint,
      checking,
      known,
    }: {
      hint: ReactNode
      checking: string
      known?: GuideAnswer | undefined
    }) {
      const result = answer ?? (entered ? undefined : known)
      const state: GuideState = busy ? 'busy' : (result?.state ?? 'open')
      const wrong = result?.state === 'bad' ? (result.at ?? inputs.at(-1)?.id) : undefined
      const next = wrong ?? missing(values)?.id ?? inputs.at(-1)?.id
      return {
        state,
        entered,
        body: (primary: boolean) => (
          <>
            <GuideFields>
              {inputs.map((input) => {
                const { id, label, secret = true, prefix, stored, keep, named = false } = input
                const value = values[id] ?? ''
                const end = ends[id] || stored
                const own = wrong && wrong !== id ? 'open' : state
                const variant = primary && next === id ? 'primary' : 'plain'
                const again = own === 'bad' && (result?.again === 'paste' || (!value && !stored))
                // Another look settles it, with the value that is entered or stored.
                const look =
                  own === 'late' ? result?.again === 'check' && next === id : own === 'bad' && !again
                return (
                  <GuideField
                    key={id}
                    label={label}
                    named={named}
                    state={own}
                    action={
                      look ? (
                        <Button variant={variant} onClick={() => run(values)}>
                          {t('gdCheckAgain')}
                        </Button>
                      ) : own === 'busy' || own === 'ok' || own === 'late' ? undefined : value &&
                        own !== 'bad' ? (
                        filled(values) && next === id ? (
                          <Button variant={variant} onClick={() => run(values)}>
                            {t('gdCheck')}
                          </Button>
                        ) : undefined
                      ) : (
                        <Button variant={variant} onClick={() => paste(id)}>
                          {t(own === 'bad' ? 'gdPasteAgain' : 'gdPaste')}
                        </Button>
                      )
                    }
                  >
                    <GuideEntry
                      ref={(node) => {
                        if (node) nodes.current.set(id, node)
                        else nodes.current.delete(id)
                      }}
                      type={secret ? 'password' : 'text'}
                      name={'guide-' + id}
                      maxLength={1024}
                      value={value}
                      readOnly={busy}
                      aria-invalid={own === 'bad' || undefined}
                      placeholder={
                        (result || (keep && stored)) && !value && end
                          ? secret
                            ? hidden(prefix, end)
                            : end
                          : label
                      }
                      mask={
                        secret && value && state !== 'open'
                          ? hidden(prefix && value.startsWith(prefix) ? prefix : '', value.slice(-4))
                          : undefined
                      }
                      onFocus={(event) => event.currentTarget.select()}
                      onChange={(event) => take(id, event.target.value, atOnce(event))}
                      onKeyDown={(event) => {
                        if (event.key !== 'Enter' || !filled(values)) return
                        event.preventDefault()
                        run(values)
                      }}
                    />
                  </GuideField>
                )
              })}
            </GuideFields>
            <GuideResult state={state}>
              {busy ? checking : (result?.say ?? (refused ? t('gdPasteSelf') : hint))}
            </GuideResult>
          </>
        ),
      }
    },
  }
}
