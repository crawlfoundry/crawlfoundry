// The only place that creates elements. Text always becomes a text node, so whatever a
// website or a search result contains is shown and never read as HTML.
export type Child = Node | string | number | null | undefined | false | Child[]
type Attributes = Record<string, string | number | boolean | null | undefined>
type Handlers = { [K in keyof HTMLElementEventMap]?: (event: HTMLElementEventMap[K]) => void }
export type Props = {
  class?: string | undefined
  // Custom properties and sizes. Set through the style object, which a strict policy allows.
  style?: Record<string, string>
  on?: Handlers
} & { [name: string]: unknown }

function add(parent: Node, children: Child[]) {
  for (const child of children)
    if (Array.isArray(child)) add(parent, child)
    else if (child !== null && child !== undefined && child !== false)
      parent.appendChild(typeof child === 'object' ? child : document.createTextNode(String(child)))
}
function dress(element: HTMLElement | SVGElement, { style, on, ...rest }: Props) {
  for (const [name, value] of Object.entries(style ?? {})) element.style.setProperty(name, value)
  for (const [name, handler] of Object.entries(on ?? {}))
    element.addEventListener(name, handler as EventListener)
  for (const [name, value] of Object.entries(rest as Attributes))
    if (value !== null && value !== undefined && value !== false)
      element.setAttribute(name, value === true ? '' : String(value))
}
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props?: Props | null,
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag)
  dress(element, props ?? {})
  add(element, children)
  return element
}
export function svg(tag: string, props?: Props | null, ...children: Child[]): SVGElement {
  const element = document.createElementNS('http://www.w3.org/2000/svg', tag)
  dress(element, props ?? {})
  add(element, children)
  return element
}
// The standalone displays have no React host.
export const moneyTip = (text: string, original: string) =>
  h('span', { class: 'money-tip', tabindex: 0, 'aria-description': original }, text)

// Starts what a press does. A call answers its refusals itself, see call() in start.ts.
export type Press = () => unknown
export function run(press: Press) {
  Promise.resolve(press()).catch(() => undefined)
}
// Replaces everything and keeps the keyboard where it was.
export function put(parent: HTMLElement, ...children: Child[]) {
  const active = document.activeElement?.getAttribute('data-key')
  parent.textContent = ''
  add(parent, children)
  if (active)
    for (const element of parent.querySelectorAll<HTMLElement>('[data-key]'))
      if (element.dataset.key === active) return element.focus({ preventScroll: true })
}
