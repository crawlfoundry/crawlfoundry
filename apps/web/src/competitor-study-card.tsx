import type { ChatPart } from '@crawlfoundry/contracts/chat'
import { StudyCard } from '@crawlfoundry/contracts/chat'
import { Button } from '@crawlfoundry/ui'
import { formatDay } from './analytics-labels.ts'
import { Card } from './chat-cards.tsx'
import { usePage } from './context.ts'
import { useStudyDetail } from './competitor-study-data.ts'
import { useStudyWords } from './competitor-study-words.ts'

type Shown = Extract<ChatPart['payload'], { kind: 'display' }>

// A deep analysis an answer points at, read again with the rights of the person who looks. Every
// step, also a purchase, happens on its page with an own click.
export function StudyDisplay({ shown }: { shown: Shown }) {
  const { t, locale, site, href, openSite } = usePage()
  const words = useStudyWords()
  const card = StudyCard.safeParse(shown.input).data
  const { data } = useStudyDetail(card?.id)
  if (!card || !data) return null
  const { run, result } = data
  const { host } = run.scope
  const ideas = (result?.ideas ?? []).map((idea) => ({
    id: idea.id,
    ...words.ideaWords(idea, host),
  }))
  const one = ideas.find(({ id }) => id === card.idea)
  const view = { cpView: 'studies' as const, cpStudy: run.number }
  return (
    <Card
      icon="compare"
      title={one?.title ?? t('cyAsk', { host })}
      note={`${t('cyTab')} · ${formatDay(result?.day ?? new Date(run.createdAt).toISOString().slice(0, 10), locale)}`}
    >
      {one ? (
        <p className="chat-card-text">{one.why}</p>
      ) : (
        ideas.length > 0 && (
          <ul className="chat-card-text">
            {ideas.slice(0, 3).map(({ id, title }) => (
              <li key={id}>{title}</li>
            ))}
          </ul>
        )
      )}
      <div className="actions">
        <Button
          variant="primary"
          icon="right"
          href={href('/domains', { ...view, site: site.workspaceId })}
          onClick={() => openSite(site, '/domains', view)}
        >
          {t('cyOpen')}
        </Button>
      </div>
    </Card>
  )
}
