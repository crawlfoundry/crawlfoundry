import { put } from './dom.ts'
import { formats } from './format.ts'
import { connect, isPlain, type Context, type Program, type ToolResult } from './host.ts'
import { notice, refused, skeleton } from './parts.ts'
import type { Answer, Display, Input, Paint, Refusal, Reply, View } from './spec.ts'
import { commonWords, fill, type Locale, type Words } from './words.ts'

// What the server puts beside an answer: the called tool, and the tools of this connection
// the display may call with whether each takes a website (apps/server/src/displays.ts).
const allowanceKey = 'crawl-foundry/display'
type Allowance = { tool?: string; calls?: Record<string, unknown> }

function answerOf(result: ToolResult): Answer | undefined {
  let found: unknown = result.structuredContent
  if (!isPlain(found))
    try {
      found = JSON.parse(result.content?.find(({ type }) => type === 'text')?.text ?? '')
    } catch {
      return undefined
    }
  return isPlain(found) && isPlain(found.data) ? { ...found, data: found.data } : undefined
}
const refusalOf = ({ structuredContent: problem }: ToolResult): Refusal => ({
  code: typeof problem?.error === 'string' ? problem.error : 'unavailable',
  reference: typeof problem?.requestId === 'string' ? problem.requestId.slice(0, 8) : null,
  ...(typeof problem?.reason === 'string' && { reason: problem.reason }),
})
const localeOf = (name: string | undefined): Locale =>
  (name ?? navigator.language).toLowerCase().startsWith('de') ? 'de' : 'en'

// Starts one display inside the chat program. catalog: entries of the app's catalog.
export async function start(
  display: Display,
  catalog: readonly Words[string][],
  mode: 'inline' | 'compact' = 'inline',
) {
  const main = document.querySelector('main') ?? document.body
  // The keys already travel with the display. The build supplies values in the same order.
  const words: Words = { ...commonWords }
  display.catalog?.forEach((key, index) => {
    const pair = catalog[index]
    if (pair) words[key] = pair
  })
  Object.assign(words, display.words)
  // Filled once the program has answered. It may send its theme before that.
  const link: { program?: Program } = {}
  let context: Context = {}
  let input: Input = {}
  let result: ToolResult | 'cancelled' | undefined
  let paint: Paint | undefined

  const draw = () => {
    put(main, paint?.())
  }
  function view(answer?: Answer, allowance?: Allowance): View<string> {
    const locale = localeOf(context.locale)
    const site = answer?.site?.id
    const tools = allowance?.calls
    const own = allowance?.tool ?? context.toolInfo?.tool?.name ?? ''
    const t: View<string>['t'] = (word, values = {}) =>
      fill(words[word]?.[locale === 'de' ? 0 : 1] ?? word, values, locale)
    async function call<T>(tool: string, args: Input): Promise<Reply<T>> {
      try {
        const { program } = link
        if (!program) throw new Error('The program is not ready')
        const takesSite = tools?.[tool] === 'site' && site !== undefined
        const reply = await program.call(tool, { ...args, ...(takesSite && { site }) })
        const found = reply.isError ? undefined : answerOf(reply)
        return found ? { answer: found as Answer<T> } : { refusal: refusalOf(reply) }
      } catch {
        return { refusal: { code: 'unavailable', reference: null } }
      }
    }
    const running = link.program
    return {
      locale,
      t,
      f: formats(locale, context.timeZone),
      tool: own,
      input,
      // Without a list from the server the tool itself refuses what is not allowed.
      can: (tool) =>
        running?.calls === true &&
        (tool === own || display.calls.includes(tool)) &&
        (!tools || tool in tools),
      call,
      open: running?.links
        ? (url) => {
            if (/^https?:\/\//.test(url)) running.open(url).catch(() => undefined)
          }
        : undefined,
      tell: (text) => {
        running?.tell(text).catch(() => undefined)
      },
      draw,
    }
  }
  function render() {
    if (result === undefined) {
      const { t } = view()
      paint = () => mode === 'inline' && skeleton(t('loading'))
    } else if (result === 'cancelled') {
      const { t } = view()
      paint = () => notice(t('cancelled'))
    } else {
      const answer = result.isError ? undefined : answerOf(result)
      const allowance = result._meta?.[allowanceKey]
      const shown = view(answer, isPlain(allowance) ? allowance : undefined)
      const failed = result.isError ? refusalOf(result) : undefined
      paint = answer
        ? display.show(answer, shown)
        : () => (failed ? refused(shown, failed) : notice(shown.t('noAnswer')))
    }
    draw()
  }

  link.program = await connect(
    {
      context(change) {
        const before = context
        context = { ...context, ...change }
        document.documentElement.dataset.theme =
          context.theme ?? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
        document.documentElement.lang = localeOf(context.locale)
        // A new theme must not take back what the person already did here.
        if (!paint || before.locale !== context.locale || before.timeZone !== context.timeZone) render()
      },
      input(value) {
        input = value
      },
      result(value) {
        result = value
        render()
      },
      cancelled() {
        result ??= 'cancelled'
        render()
      },
    },
    mode,
  )
}
