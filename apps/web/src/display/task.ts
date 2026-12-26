import type { Child } from './dom.ts'
import { button, notice, refused, toned } from './parts.ts'
import type { Input, View } from './spec.ts'
import type { Words } from './words.ts'

export const taskWords = {
  taskCreate: ['Aufgabe anlegen', 'Create a task'],
  taskCreated: ['Aufgabe {number} ist angelegt.', 'Task {number} is created.'],
  taskSame: ['Dafür gibt es schon Aufgabe {number}.', 'Task {number} is already there for this.'],
  taskDismissed: [
    'Aufgabe {number} dafür wurde schon verworfen.',
    'Task {number} for this was already dismissed.',
  ],
} as const satisfies Words
type Made = { number: number; status: 'created' | 'same' | 'dismissed' }
const outcomes = { created: 'taskCreated', same: 'taskSame', dismissed: 'taskDismissed' } as const
// The tool behind the button. A display that offers it names it in calls.
export const taskTool = 'actions_save'

// Turns what a display shows into a task. key names it, so that the button stays pressed once.
export function taskMaker<K extends string>(view: View<K | keyof typeof taskWords>) {
  const { t, can, call, draw } = view
  const done = new Map<string, (kind: string) => Child>()
  const busy = new Set<string>()
  async function create(key: string, task: Input) {
    if (busy.has(key)) return
    busy.add(key)
    draw()
    const reply = await call<Made>(taskTool, { action: 'create', ...task })
    busy.delete(key)
    const { refusal } = reply
    if (refusal) done.set(key, () => refused(view, refusal))
    else {
      const { status, number } = reply.answer.data
      const text = t(outcomes[status], { number })
      const tone = status === 'created' ? 'good' : 'plain'
      done.set(key, (kind) => (kind === 'link' ? toned(tone, text) : notice(text, tone)))
    }
    draw()
  }
  return {
    // The answer, in place of the button once there is one.
    offer: (key: string, task: Input, kind: 'primary' | 'plain' | 'link' = 'plain'): Child =>
      done.get(key)?.(kind) ??
      (can(taskTool) &&
        button(t('taskCreate'), () => create(key, task), {
          kind,
          key: 'task-' + key,
          disabled: busy.has(key),
        })),
  }
}
