import { Button, Dialog } from '@crawlfoundry/ui'
import type { DocumentId } from '@crawlfoundry/contracts/documents'
import type { QuestionBatchResult } from '@crawlfoundry/contracts/visibility-export'
import { usePage } from './context.ts'
import { usePlanLine, useWatchCommand } from './question-watch.tsx'

// What a change of several questions did, and why some of them stayed.
export function useChangeQuestions(say: (text: string) => void) {
  const { t, client } = usePage()
  const command = useWatchCommand('visibility-questions')
  const planLine = usePlanLine()
  const stayed = {
    duplicate: 'kvStayDuplicate',
    limit: 'kvStayLimit',
    running: 'kvStayRunning',
    missing: 'kvStayMissing',
  } as const
  return {
    ...command,
    change: (
      input: Parameters<typeof client.changeQuestions>[0],
      text: (count: number) => string,
      done?: (reply: QuestionBatchResult) => void,
    ) =>
      command.run(
        () => client.changeQuestions(input),
        (reply) => {
          const reasons = Map.groupBy(reply.refused, (row) => row.reason)
          say(
            [
              ...(reply.done.length ? [text(reply.done.length)] : []),
              ...[...reasons].map(([reason, rows]) => t(stayed[reason], { count: rows.length })),
              // What a run costs more from now on.
              ...reply.schedules
                .filter(({ perRunCents }) => perRunCents.after > perRunCents.before)
                .map((schedule) => planLine(schedule)),
            ].join(' '),
          )
          done?.(reply)
        },
      ),
  }
}

export function DeleteQuestions({
  ids,
  close,
  done,
  say,
}: {
  ids: DocumentId[]
  close: () => void
  done: () => void
  say: (text: string) => void
}) {
  const { t } = usePage()
  const { change, pending, retryable, problem } = useChangeQuestions(say)
  return (
    <Dialog
      title={t('kvDeleteTitle', { count: ids.length })}
      closeLabel={t('close')}
      close={() => {
        if (!pending) close()
      }}
      settled
    >
      <div className="stack">
        <p>{t('kvDeleteText', { count: ids.length })}</p>
        {problem}
        <div className="actions end">
          <Button disabled={pending} onClick={close}>
            {t('cancel')}
          </Button>
          <Button
            variant="primary"
            icon={pending ? 'loading' : 'trash'}
            disabled={pending || retryable}
            onClick={() =>
              change(
                { action: 'delete', prompts: ids, confirmed: true },
                (count) => t('kvDeleted', { count }),
                () => {
                  close()
                  done()
                },
              )
            }
          >
            {t('kvDelete')}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}
