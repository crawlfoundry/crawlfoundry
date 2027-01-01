import { useLayoutEffect, useRef, type RefObject } from 'react'

type Entry = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
// Typing, choosing and picking a file are entries. A search only narrows what is shown,
// unless its field says that it takes something new (data-entry).
const asEntry = (target: EventTarget | null): Entry | undefined =>
  (target instanceof HTMLInputElement &&
    (target.type !== 'search' || target.dataset.entry !== undefined)) ||
  target instanceof HTMLTextAreaElement ||
  target instanceof HTMLSelectElement
    ? target
    : undefined
const isTicked = (field: Entry): field is HTMLInputElement =>
  field instanceof HTMLInputElement && (field.type === 'checkbox' || field.type === 'radio')
const valueOf = (field: Entry) => (isTicked(field) ? String(field.checked) : field.value)
// Choices made with buttons: a day, a rhythm, a format.
const choices = '[aria-pressed], [role="radio"], [role="option"], [role="checkbox"], [role="switch"]'

// What somebody entered in a window. A field counts from its first change until it holds
// its former value again. Fields of an earlier step stay counted after they are gone, and
// so does a field the window emptied itself, as after adding a row. Each page counts for itself.
export function useEntries(ref: RefObject<HTMLElement | null>, settled: boolean) {
  const changed = useRef(new Set<Entry>())
  const chosen = useRef(false)
  const dropped = useRef(false)
  useLayoutEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    const before = new WeakMap<Entry, string>()
    const own = (target: EventTarget | null) =>
      target instanceof Element && target.closest('dialog, .dialog-page') === dialog
    const meet = (target: EventTarget | null) => {
      const field = asEntry(target)
      if (field && !before.has(field))
        before.set(field, isTicked(field) ? String(field.defaultChecked) : field.value)
    }
    const enter = (event: Event) => {
      const field = asEntry(event.target)
      if (!field || !own(field)) return
      delete field.dataset.kept
      if (valueOf(field) === before.get(field)) changed.current.delete(field)
      else changed.current.add(field)
    }
    const focus = (event: Event) => meet(event.target)
    const choose = (event: Event) => {
      if (event.target instanceof Element && own(event.target) && event.target.closest(choices))
        chosen.current = true
    }
    const drop = (event: DragEvent) => {
      if (own(event.target) && event.dataTransfer?.files.length) dropped.current = true
    }
    // The field that has the focus from the start never tells that it got it.
    meet(document.activeElement)
    dialog.addEventListener('focusin', focus)
    dialog.addEventListener('input', enter)
    dialog.addEventListener('change', enter)
    dialog.addEventListener('click', choose)
    dialog.addEventListener('drop', drop)
    return () => {
      dialog.removeEventListener('focusin', focus)
      dialog.removeEventListener('input', enter)
      dialog.removeEventListener('change', enter)
      dialog.removeEventListener('click', choose)
      dialog.removeEventListener('drop', drop)
    }
  }, [ref])
  useLayoutEffect(() => {
    if (!settled) return
    changed.current.clear()
    chosen.current = false
    dropped.current = false
  }, [settled])
  // Locked fields are being saved. Then the window itself decides whether it may close.
  const isSaving = () => {
    const fields = [...changed.current].filter((field) => field.isConnected)
    return fields.length > 0 && fields.every((field) => field.matches(':disabled'))
  }
  // Saved on its own or no longer needed while the window stays open (data-kept).
  const isKept = (field: Entry) => field.dataset.kept !== undefined
  // Something would be lost.
  const any = () => (![...changed.current].every(isKept) || dropped.current) && !isSaving()
  // Something was at least chosen, so a click beside the window is no way out.
  return { any, touched: () => any() || chosen.current }
}
