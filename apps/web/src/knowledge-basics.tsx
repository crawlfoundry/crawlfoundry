import { Dialog, Notice } from '@crawlfoundry/ui'
import { errorLabel } from './api.ts'
import { usePage } from './context.ts'
import { useBasics } from './action-api.ts'
import { topicTitle } from './knowledge-topics.ts'
import { Paged } from './paged.tsx'

// The SEO basics every agent reads before it works: topics with their rules.
export function KnowledgeBasics({ close }: { close: () => void }) {
  const { t, locale } = usePage()
  const query = useBasics()
  const basics = query.data?.basics
  const rules = basics?.topics.reduce((sum, topic) => sum + topic.ruleCount, 0) ?? 0
  return (
    <Dialog title={t('agKnowledge')} closeLabel={t('close')} close={close}>
      <div className="stack">
        {query.isPending ? (
          <p className="sub">{t('loading')}</p>
        ) : query.isError ? (
          <Notice tone="red" alert title={t(errorLabel(query.error))} />
        ) : !basics ? (
          <Notice icon="book" title={t('agKnowledgeMissing')} />
        ) : (
          <>
            <p className="sub">
              {t('agKnowledgeCount', { topics: basics.topics.length, rules })} · {t('agKnowledgeUsed')}
            </p>
            <Paged items={basics.topics} most={8}>
              {(shown) => (
                <ul className="feature-plain ac-topics">
                  {shown.map((topic) => (
                    <li key={topic.topic}>
                      <strong>{topicTitle(topic, locale)}</strong>
                      <span className="sub">{t('agRuleCount', { count: topic.ruleCount })}</span>
                      {topic.summary && <p className="sub">{topic.summary}</p>}
                    </li>
                  ))}
                </ul>
              )}
            </Paged>
            <p className="sub">{t('agKnowledgeSource')}</p>
          </>
        )}
      </div>
    </Dialog>
  )
}
