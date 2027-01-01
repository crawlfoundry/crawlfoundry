import type { ReactNode } from 'react'
import { Button, Icon, type SymbolName } from '@crawlfoundry/ui'
import { usePage } from './context.ts'

export type Tile = {
  id: string
  icon: SymbolName
  title: string
  text: string
  // The highest price, what is here already or the way on.
  figure: ReactNode
  price?: number | undefined
  look?: 'here' | 'next' | 'busy'
  run?: (() => void) | undefined
}

// How much a source brought. Nothing is an answer too, but no success.
export function Delivered({ count, checked = false }: { count: number; checked?: boolean }) {
  const { t, locale } = usePage()
  if (!count) return <span className="sub">{t('kfHere', { count })}</span>
  return (
    <>
      <Icon name="done" />
      {checked ? t('kfChecked', { count: count.toLocaleString(locale) }) : t('kfHere', { count })}
    </>
  )
}
export function OnItsWay() {
  const { t } = usePage()
  return (
    <>
      <Icon name="loading" />
      {t('kfFetching')}
    </>
  )
}

// One source of questions: what it delivers, and one click to get it.
export function SourceTile({ tile, disabled }: { tile: Tile; disabled: boolean }) {
  const { icon, title, text, figure, look, run } = tile
  const body = (
    <>
      <span className={'tile ' + (look === 'here' ? 'teal' : 'neutral')}>
        <Icon name={icon} />
      </span>
      <span className="kd-card-title">
        <strong>{title}</strong>
        <b className="kd-card-price">{figure}</b>
      </span>
      <span className="sub">{text}</span>
    </>
  )
  const className = 'kd-card' + (look ? ' ' + look : '')
  return run ? (
    <Button review={tile.price} variant="plain" className={className} disabled={disabled} onClick={run}>
      {body}
    </Button>
  ) : (
    <div className={className}>{body}</div>
  )
}
