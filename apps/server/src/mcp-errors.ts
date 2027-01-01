import { randomUUID } from 'node:crypto'
import {
  errorRules,
  problemBody,
  shortReference,
  type ConflictReason,
  type Retry,
  type WatchingIssue,
} from '@crawlfoundry/contracts/errors'
import { Fault } from '@crawlfoundry/core'
import { logContext } from '@crawlfoundry/core/log'
import { connecting } from '@crawlfoundry/core/capabilities/registry'
import { codeFor, logFailure } from './transport.ts'

const advice: Record<Retry, (seconds?: number) => string> = {
  no: () => 'Do not repeat the same call. Change the input or ask the user.',
  now: () => 'You may repeat the call once.',
  later: (seconds = 30) => `Retry after ${seconds} seconds.`,
  reload: () => 'Read the current state again, then decide.',
}

const again = 'Call the same preview tool again and confirm its new previewId.'
// What happened and what to do now, where the code alone leaves it open.
const reasonAdvice: Partial<Record<ConflictReason, string>> = {
  start_forbidden:
    'This connection cannot start the agent. Ask a signed-in person to open the task and confirm the price in the app.',
  ai_day: 'The daily limit for pending or unusable AI texts would be exceeded. Try later.',
  ai_month: 'The remaining monthly AI budget cannot cover this purchase. Try next month.',
  domain_unavailable:
    'This domain cannot be added here. Check the client and any pending site removal with the owner.',
  site_price: 'Ask the owner to check the price of adding a website in the app.',
  confirm_competitor: 'Confirm the domain in the competitor list first.',
  prompt_answered:
    'This question has answers. Create another question to change its wording, brand, country or language.',
  schedule_exists: 'Use the existing schedule for this website or report.',
  no_open_steps: 'There are no open steps for a new task.',
  grid_single: 'Use a one-off measurement or save a grid with at least two runs.',
  grid_inactive: 'Only a draft can start. Only paused or blocked grids can resume.',
  not_connected: 'Connect Search Console and load data for this website first.',
  claim_required: 'Claim the open task before reporting work or asking a question.',
  question_pending: 'Wait for the answer to the previous question.',
  lab_text_missing: 'Supply your own text again. No current draft is available.',
  lab_not_ready: 'Wait for the lab run to finish or refresh the passages before selecting them.',
  lab_gap_missing: 'Choose an open gap from the current lab result.',
  no_rivals: 'Choose a competitor before exporting the comparison.',
  missing_list: 'A required list is missing. Check the market and the selected competitors.',
  partial_list: 'A competitor list is incomplete. Only complete lists can establish absence.',
  report_private:
    'Custom text can also contain purchased figures. Check that all data is cleared for this website’s client and every recipient belongs to that client.',
  needs_purchase:
    'Nothing started, because it costs money here. Get the price with audit_preview, then use purchases_confirm.',
  preview_expired: `This preview expired. Nothing was charged. ${again}`,
  preview_outdated: `The price or what it covers changed since this preview. Nothing was charged. ${again}`,
  already_bought:
    'The same was bought since this preview or is on its way. Nothing was charged. runs_get shows what is running, a new preview what is still missing.',
  insufficient_funds:
    'The balance no longer covers this purchase. Nothing was charged. Tell the user to top it up. A new preview names what is missing and the link for it.',
  paused:
    'This schedule is paused. Nothing started and nothing was charged. Resume it first with schedules_save, action set_state.',
  ended: 'This schedule ended. It needs a new end date first, see schedules_preview.',
  already_running:
    'A run of this schedule is still under way, so no other one started. schedules_list with view runs shows it.',
  changed_since:
    'Somebody changed this schedule since that version, so nothing was saved. Read it again with schedules_list, view one, and send its new version.',
}

// Why the watched keywords stay as they are, and what a person can do about it.
// The name of the schedule is text of a person, so it only stands in its field, never in this sentence.
function watchingAdvice({ by, room }: WatchingIssue) {
  if (by === 'campaign')
    return ' An approved ranking campaign still measures this keyword. Try again when its measurements are finished.'
  const name = 'The paid schedule named in watching'
  return room === undefined
    ? ` ${name} measures these keywords at every run, so this needs the right to buy in rankings and a tool of rankings. A person can grant it to this connection or change the watched keywords in the app.`
    : ` ${name} has a confirmed limit per run. ${room} more keywords fit, nothing was changed. A person can raise the limit of the schedule in the app.`
}

function toolAdvice(tool: string, { error, reason, fields }: ReturnType<typeof problemBody>) {
  if (error === 'invalid_request' && fields?.some(({ issue }) => issue === 'visible_text_required'))
    return 'Enter the answer with visible text.'
  if (error === 'not_found' && fields?.some(({ issue }) => issue === 'not_watched'))
    return 'No watched keywords match. Check rankings_keywords or start watching keywords before buying.'
  if (reason === 'already_bought' && tool === 'schedules_preview')
    return 'A schedule already covers this selection. Use schedules_list and edit the existing schedule.'
  if (reason === 'changed_since' && !tool.startsWith('schedules_')) return undefined
  return reason && reasonAdvice[reason]
}

// The one shape of a failed MCP tool call (docs/adr/0013-errors.md). The model
// reads the text line, programs read structuredContent with the same fields
// as an HTTP problem. Server faults are logged under the same request ID.
// Expected outcomes such as a refused purchase are tool results, not errors.
// `elsewhere` names another tool of the same connection when the source of this one is not set up.
export function toolFailure(error: unknown, tool: string, elsewhere?: string) {
  const code = codeFor(error)
  const rule = errorRules[code]
  const requestId = logContext().requestId ?? randomUUID()
  logFailure('tool', error, { requestId, status: rule.status, code, tool })
  const problem = problemBody(code, requestId, error instanceof Fault ? error.details : {})
  if (problem.fields?.some((field) => field.matches?.length)) problem.untrusted = ['fields.matches.name']
  else if (problem.watching?.schedule) problem.untrusted = ['watching.schedule']
  const why = toolAdvice(tool, problem)
  const next =
    (problem.callWith ? 'Call ' + problem.callWith + ' instead.' : undefined) ??
    why ??
    (code === 'not_configured' && problem.fields?.some((field) => field.path === 'repository')
      ? connecting.person
      : undefined) ??
    (problem.reason === 'consent_missing'
      ? `Repeating the call does not help. ${problem.fields ? connecting.second : connecting.consent}`
      : code === 'not_configured' && problem.fields?.some(({ path }) => path === 'crawler')
        ? 'Repeating the call does not help. The operator of this installation has to start the crawler, see the settings under Operator, System. Tell the user.'
        : code === 'not_configured' && problem.fields
          ? `Repeating the call does not help, this installation has no service for it.${problem.fields.some(({ allowed }) => allowed) ? ' Use one of the allowed values.' : ''} The operator can set the service up.`
          : code === 'not_configured'
            ? `Repeating the call does not help. The operator of this installation has to set up the source of this data in the settings under Operator, Providers. Tell the user.` +
              (elsewhere ? ' ' + elsewhere : '')
            : code === 'not_found' && problem.fields
              ? problem.fields.some(({ path }) => path === 'site')
                ? 'sites_list names the websites this connection reaches. For others a person has to add them to the connection.'
                : 'Nothing here has this ID. It was deleted or is of something else. Read the list it came from again.'
              : advice[problem.retry ?? rule.retry](problem.retryAfter))
  const fields = problem.fields
    ?.map(({ path, issue, allowed, matches, minimum, maximum, unit }) => {
      const names = matches?.length
        ? ', choose an ID from untrusted matches: ' + JSON.stringify(matches)
        : ''
      const choice = allowed ? `, allowed: ${allowed.join(', ')}` : ''
      const room = [
        ...(minimum === undefined ? [] : ['at least ' + String(minimum)]),
        ...(maximum === undefined ? [] : ['at most ' + String(maximum)]),
      ].map((end) => `, ${end}${unit ? ' ' + unit : ''}`)
      return `${path || 'input'} (${issue}${choice}${room.join('')}${names})`
    })
    .join(', ')
  return {
    isError: true as const,
    structuredContent: problem,
    content: [
      {
        type: 'text' as const,
        // A known reason says more than the title of the code.
        text: `${code}:${why ? '' : ` ${rule.title}.`}${fields ? ` Check ${fields}.` : ''}${problem.watching ? watchingAdvice(problem.watching) : ''} ${next} Reference ${shortReference(requestId)}.`,
      },
    ],
  }
}
