import { useEffect, useState } from 'react'
import { Tip } from './supplier-tooltip.tsx'

// Every `title` on the page in the tip of the product. The browser would add its own one after a
// moment, so a title stays empty for as long as the pointer rests on its element.
type Hint = { host: Element; text: string; x: number; release: () => void }

// The text of an element, or of a drawing, which keeps it in a child.
function titleOf(host: Element) {
  const caption = host instanceof SVGElement && host.querySelector(':scope > title')
  return caption
    ? {
        id: caption.id,
        read: () => caption.textContent,
        write: (text: string) => (caption.textContent = text),
      }
    : {
        id: '',
        read: () => host.getAttribute('title'),
        write: (text: string) => host.setAttribute('title', text),
      }
}
// From one hint to the next, such as along the months of a line, there is no pause.
const pause = 250
const named = 'button, a, input, select, textarea, [role]'
function take(host: Element, x: number): Hint {
  const title = titleOf(host)
  const text = title.read() ?? ''
  title.write('')
  // Assistive technology keeps the text, as the name where there is no other one. A drawing may
  // take its name from the very title that is empty now.
  const own = !!title.id && host.getAttribute('aria-labelledby') === title.id
  if (own) host.removeAttribute('aria-labelledby')
  // A field or switch with a <label> has its name from there.
  const labelled = 'labels' in host && host.labels instanceof NodeList && host.labels.length > 0
  const nameless =
    !labelled &&
    host.matches(named) &&
    !host.matches('[aria-label], [aria-labelledby]') &&
    (host instanceof SVGElement || !host.textContent.trim())
  const spoken = nameless ? 'aria-label' : 'aria-description'
  const add = !host.hasAttribute(spoken)
  if (add) host.setAttribute(spoken, text)
  return {
    ...{ host, text, x },
    release() {
      if (add) host.removeAttribute(spoken)
      if (own) host.setAttribute('aria-labelledby', title.id)
      // Something else may stand there by now, or nothing at all.
      if (title.read() === '') title.write(text)
    },
  }
}

export function HintLayer() {
  const [shown, show] = useState<Hint>()
  useEffect(() => {
    let held: Hint | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    let open = false
    let left = -Infinity
    function hide() {
      clearTimeout(timer)
      show(undefined)
      open = false
    }
    function release() {
      if (open) left = performance.now()
      hide()
      held?.release()
      held = undefined
    }
    function follow(event: PointerEvent) {
      if (event.pointerType !== 'mouse') return
      let host = event.target instanceof Element ? event.target : null
      // A value that names its source has a tip of its own.
      while (host && host !== held?.host && !host.matches('.src-v') && !titleOf(host).read())
        host = host.parentElement
      if (host && host === held?.host && !titleOf(host).read()) return
      release()
      if (!host || host.matches('.src-v')) return
      held = take(host, event.clientX)
      timer = setTimeout(
        (hint: Hint) => {
          open = true
          show(hint)
        },
        performance.now() - left < pause ? 0 : pause,
        held,
      )
    }
    const stop = new AbortController()
    const { signal } = stop
    document.addEventListener('pointerover', follow, { signal })
    document.addEventListener('pointermove', follow, { signal, passive: true })
    document.documentElement.addEventListener('pointerleave', release, { signal })
    document.addEventListener('pointerdown', hide, { signal, capture: true })
    document.addEventListener('keydown', hide, { signal, capture: true })
    addEventListener('scroll', hide, { signal, capture: true, passive: true })
    return () => {
      stop.abort()
      release()
    }
  }, [])
  return (
    shown && (
      <Tip at={shown.host} x={shown.x}>
        {shown.text}
      </Tip>
    )
  )
}
