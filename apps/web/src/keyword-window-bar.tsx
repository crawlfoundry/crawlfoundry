import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { Button, Field, SelectionBar } from '@crawlfoundry/ui'
import { ListName } from '@crawlfoundry/contracts/keywords'
import { usePage } from './context.ts'
import { useKeywordLists } from './keyword-lists-dialogs.tsx'
import { Paged } from './paged.tsx'
import './keyword-window.css'

type BarProps = Omit<ComponentProps<typeof SelectionBar>, 'label' | 'closeLabel' | 'moreLabel'>

// The one selection bar for keywords, in the keyword database, on a page and in
// the keyword window. The list is chosen or created right above the bar, never
// in a second dialog.
export function KeywordBar({
  actions,
  addTo,
  heading,
  withoutList = false,
  disabled = false,
  priority = 0,
  short,
  name,
  ...bar
}: BarProps & {
  // The chosen or new list, null for the database without a list.
  addTo: (list: string | null) => void
  // Names what is added, such as "3 Keywords hinzufügen zu".
  heading: string
  withoutList?: boolean
  disabled?: boolean
  priority?: number
  short?: string
  // The action itself, if it is more than adding to a list.
  name?: string
}) {
  const { t } = usePage()
  const [open, setOpen] = useState(false)
  const label = name ?? t('kwAddToList')
  return (
    <>
      <SelectionBar
        {...bar}
        label={t('klSelection')}
        closeLabel={t('klSelectionClear')}
        moreLabel={t('klMore')}
        actions={[
          {
            id: 'list',
            label,
            short: short ?? label,
            icon: 'bookmark',
            priority,
            disabled,
            run: () => setOpen(true),
          },
          ...actions,
        ]}
      />
      {open && (
        <AboveBar title={heading} anchor={label} close={() => setOpen(false)}>
          <ListChoice
            withoutList={withoutList}
            pick={(list) => {
              setOpen(false)
              addTo(list)
            }}
          />
        </AboveBar>
      )}
    </>
  )
}

// A small choice right above its button. Escape closes only this choice, so a
// window around it stays open.
function AboveBar({
  title,
  anchor,
  close,
  children,
}: {
  title: string
  anchor: string
  close: () => void
  children: ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  const closing = useRef(close)
  closing.current = close
  useLayoutEffect(() => {
    const place = () => {
      const own = ref.current
      const scope = own?.closest('dialog') ?? document
      const bar = scope.querySelector('.floating-selection')
      if (!own || !bar) return
      const button = [...bar.querySelectorAll<HTMLElement>('.floating-selection-actions > .btn')].find(
        (b) => b.title === anchor,
      )
      const at = (button ?? bar).getBoundingClientRect()
      const room = (own.closest('dialog') ?? document.body).getBoundingClientRect()
      const left = Math.min(at.left, room.right - own.offsetWidth - 10)
      own.style.left = Math.max(room.left + 10, left) + 'px'
      own.style.bottom = window.innerHeight - bar.getBoundingClientRect().top + 8 + 'px'
    }
    place()
    const watch = new ResizeObserver(place)
    if (ref.current) watch.observe(ref.current)
    window.addEventListener('resize', place)
    return () => {
      watch.disconnect()
      window.removeEventListener('resize', place)
    }
  }, [anchor])
  useEffect(() => {
    const before = document.activeElement
    ref.current?.focus({ preventScroll: true })
    const away = (event: PointerEvent) => {
      if (!ref.current?.contains(event.target as Node)) closing.current()
    }
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      closing.current()
    }
    document.addEventListener('pointerdown', away)
    document.addEventListener('keydown', key, true)
    return () => {
      document.removeEventListener('pointerdown', away)
      document.removeEventListener('keydown', key, true)
      if (before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true })
    }
  }, [])
  return (
    <div className="kw-above" ref={ref} role="group" aria-label={title} tabIndex={-1}>
      <strong>{title}</strong>
      {children}
    </div>
  )
}

function ListChoice({
  withoutList,
  pick,
}: {
  withoutList: boolean
  pick: (list: string | null) => void
}) {
  const { t, locale } = usePage()
  const query = useKeywordLists()
  const [name, setName] = useState('')
  const lists = query.data?.lists ?? []
  const manual = lists.filter((list) => list.mode === 'manual')
  const wanted = name.trim()
  // A smart list fills itself by its rules and takes no keyword by hand.
  const smart = lists.some((list) => list.mode === 'smart' && list.name === wanted)
  return (
    <>
      <div className="kw-lists">
        <Paged items={manual} most={5} of="">
          {(shown) =>
            shown.map((list) => (
              <Button key={list.id} variant="ghost" onClick={() => pick(list.name)}>
                <bdi>{list.name}</bdi>
                <small>{list.count.toLocaleString(locale)}</small>
              </Button>
            ))
          }
        </Paged>
        {withoutList && (
          <Button variant="ghost" onClick={() => pick(null)}>
            <span>{t('kwNoList')}</span>
            <small>{t('kwNoListHint')}</small>
          </Button>
        )}
        {query.isPending && <p className="sub">{t('loading')}</p>}
      </div>
      <form
        className="kw-new-list"
        onSubmit={(event) => {
          event.preventDefault()
          if (!smart && ListName.safeParse(wanted).success) pick(wanted)
        }}
      >
        <Field type="text" label={t('kwNewList')} value={name} change={setName} maxLength={80} />
        <Button type="submit" icon="plus" disabled={smart || !ListName.safeParse(wanted).success}>
          {t('kwCreateList')}
        </Button>
        {smart && <p className="sub">{t('kwSmartList')}</p>}
      </form>
    </>
  )
}
