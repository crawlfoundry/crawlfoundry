import { Badge, Icon, Panel } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import type { Label } from './messages.ts'
import type { Lane } from './action-data.ts'

const people = {
  acContent: ['document', 'blue'],
  acRank: ['trend', 'purple'],
  acTech: ['audit', 'teal'],
  acReport: ['report', 'blue'],
  acSchedule: ['clock', 'amber'],
} as const
type Example = [keyof typeof people, Label, Label, string, number?, [number, number]?]
// Only the static alpenrad.de preview uses these figures. They never enter a workspace query.
const cards: Record<Lane, Example[]> = {
  review: [
    ['acContent', 'acDescriptions', 'acToday', '08:14'],
    ['acRank', 'acKeywords', 'acToday', '07:52'],
    ['acTech', 'acRedirects', 'acYesterday', '18:31'],
    ['acContent', 'acGuide', 'acYesterday', '16:05'],
    ['acSchedule', 'acCrawl', 'acToday', '06:00'],
  ],
  planned: [
    ['acSchedule', 'acUpdate', 'acTomorrow', '06:00', 22],
    ['acSchedule', 'acAudit', 'acMonday', '06:00', 2],
    ['acReport', 'acDecember', 'acJanuary', '', 31],
  ],
  working: [
    ['acTech', 'acLinks', 'acToday', '08:02', 4, [3, 5]],
    ['acRank', 'acGap', 'acToday', '08:20', 2, [1, 3]],
  ],
  done: [
    ['acReport', 'acNovember', 'acYesterday', '18:30', 31],
    ['acSchedule', 'acUpdated', 'acYesterday', '06:00', 22],
    ['acContent', 'acAlt', 'acFriday', '', 5],
    ['acContent', 'acLeasing', 'acNovemberDay', '', 3],
  ],
}
const agents = [
  [
    'acContent',
    'acContentRole',
    'acWaitingForYou',
    'amber',
    'acWrite',
    'acToday',
    '08:14',
    'Claude Code',
    'acFast',
    1000,
    312,
  ],
  [
    'acRank',
    'acRankRole',
    'acActive',
    'teal',
    'acGap',
    'acToday',
    '08:20',
    'acHosted',
    'acSteady',
    800,
    184,
  ],
  [
    'acTech',
    'acTechRole',
    'acActive',
    'teal',
    'acLinks',
    'acToday',
    '08:02',
    'acRoutines',
    'acSteady',
    500,
    71,
  ],
  [
    'acReport',
    'acReportRole',
    'acDisconnected',
    'neutral',
    'acNovember',
    'acYesterday',
    '18:30',
    'ChatGPT',
    'acCalm',
    300,
    31,
  ],
] as const

function usePrice() {
  const { locale } = usePage()
  const euro = new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' })
  return (cents: number) => euro.format(cents / 100)
}

export function previewCount(lane: Lane) {
  return cards[lane].length
}

export function PreviewCards({ lane }: { lane: Lane }) {
  const { t } = usePage()
  const price = usePrice()
  return cards[lane].map(([by, title, day, time, cents, steps]) => {
    const [icon, tone] = people[by]
    const cost =
      cents === undefined
        ? t(title === 'acCrawl' ? 'failed' : 'acReviewShort')
        : lane === 'done'
          ? price(cents)
          : t(steps ? 'acSoFar' : 'acEstimate', { price: price(cents) })
    return (
      <li key={title} className="panel ac-card">
        <span className="feature-row sub">
          <span className={'tile ' + tone}>
            <Icon name={icon} />
          </span>
          {t(by)}
        </span>
        <strong>{t(title)}</strong>
        {steps && (
          <span className="feature-row ac-step">
            <progress value={steps[0]} max={steps[1]} aria-label={t(title)} />
            {steps.join('/')}
          </span>
        )}
        <span className="feature-row split sub">
          <span>
            {t(day)} {time}
          </span>
          <span>{cost}</span>
        </span>
      </li>
    )
  })
}

export function Agents() {
  const { t } = usePage()
  const price = usePrice()
  return (
    <div className="stack">
      <div className="stack compact">
        <div>
          <Badge icon="eye" tone="blue">
            {t('msExampleSite')}
          </Badge>
        </div>
        <p className="sub">{t('acAgentHint')}</p>
      </div>
      <div className="ac-agents">
        {agents.map(([name, role, status, tone, task, day, time, place, pace, budget, used]) => (
          <Panel
            key={name}
            title={
              <span className="feature-row">
                <Icon name="bot" />
                {t(name)}
              </span>
            }
            tools={<Badge tone={tone}>{t(status)}</Badge>}
          >
            <div className="feature-pad stack">
              <div className="stack compact">
                <p>{t(role)}</p>
                <p className="sub">
                  {t('acLastRun')} · {t(task)} · {t(day)} {time}
                </p>
              </div>
              <dl>
                <div>
                  <dt>{t('acPlace')}</dt>
                  <dd>{place === 'acHosted' || place === 'acRoutines' ? t(place) : place}</dd>
                </div>
                <div>
                  <dt>{t('acSpeed')}</dt>
                  <dd>{t(pace)}</dd>
                </div>
                <div>
                  <dt>{t('acBudget')}</dt>
                  <dd>
                    {t('acSpent', { used: price(used), budget: price(budget) })}
                    <progress value={used} max={budget} aria-label={t('acBudget')} />
                  </dd>
                </div>
              </dl>
            </div>
          </Panel>
        ))}
      </div>
    </div>
  )
}
