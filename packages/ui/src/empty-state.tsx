import type { ReactNode } from 'react'
import { Icon } from './primitives.tsx'

// The one empty and first-fetch state of every page and tab. Behind it stands
// the shape of what the area will show once data exists (labels, frames and
// lines, never numbers), faded and softly blurred once for the whole frame.
// In front: a short title, at most one primary action with its price and one
// short line. Every tab of an area uses the same state and passes only its own
// backdrop. The frame stands directly below the page head, outside any panel, and
// has one height on every page, which follows from the window alone. Title and
// action stand at the same place in every state. More content of the page
// follows below (tests/browser/empty-state-size.test.ts).
export type EmptyStateKind =
  'start' | 'parts' | 'running' | 'failed' | 'connect' | 'locked' | 'empty' | 'filtered'

export type EmptyPart = {
  key: string
  label: string
  ready: boolean
  failed?: boolean
  // Date and origin of a part already in the profile, or its price.
  note?: string
}

// The short reference of a failure, copyable for a problem report. The page
// builds it with failureView (apps/web/src/failure-view.ts).
export type EmptyReference = {
  // Visible text, for example "Reference 7f3a9c21".
  text: string
  // What lands on the clipboard.
  value: string
  copyLabel: string
}

export type EmptyProgress = {
  done: number
  total: number
  label: string
  eta?: string
}

export function EmptyState({
  state,
  backdrop,
  title,
  action,
  note,
  fine,
  parts,
  partsLabel,
  progress,
  reference,
  cancel,
  ask,
  tool = false,
}: {
  state: EmptyStateKind
  backdrop: ReactNode
  title: string
  // One primary action with its price in the label, or a field with its button.
  action?: ReactNode
  // At most one short line under the title, for example the reason of a failure.
  note?: ReactNode
  // A small line under the action, for example "Nothing was charged".
  fine?: ReactNode
  parts?: EmptyPart[] | undefined
  partsLabel?: string | undefined
  progress?: EmptyProgress | undefined
  // A failed fetch or run: its short reference, small and copyable under the action.
  reference?: EmptyReference | undefined
  // A quiet stop control while running, for example "Cancel".
  cancel?: ReactNode
  // Locked: who can unlock it and the request to them, for example "Ask Lena".
  ask?: ReactNode
  // A tool asks before it shows, so its frame is half as high and leaves room for
  // the options below. Every state of every tool uses it, pages never do.
  tool?: boolean
  /** @deprecated Ignored. The frame sets its own size. */
  height?: number | undefined
  /** @deprecated Ignored. The frame looks the same everywhere. */
  className?: string | undefined
}) {
  const running = state === 'running'
  const failed = state === 'failed'
  return (
    <section
      className={'empty-state es-' + state + (tool ? ' es-tool' : '')}
      aria-busy={running || undefined}
    >
      <div className="es-backdrop" aria-hidden="true" inert>
        {backdrop}
      </div>
      {running && <div className="es-veil" aria-hidden="true" />}
      <div className="es-front" role={failed ? 'alert' : 'status'}>
        <h2 className="es-title">
          {failed && <Icon name="error" />}
          {state === 'locked' && <Icon name="shield" />}
          <span>{title}</span>
        </h2>
        {/* The line keeps its place without a text, so the action never moves.
            A request to the owner brings its own line. */}
        {(note || !ask || action) && <p className="es-note">{note}</p>}
        {progress ? (
          <div className="es-progress">
            <div
              className="es-bar"
              role="progressbar"
              aria-label={progress.label}
              aria-valuemin={0}
              aria-valuemax={progress.total}
              aria-valuenow={progress.done}
            >
              <i
                style={{
                  width:
                    (100 * Math.min(progress.done, progress.total)) / Math.max(progress.total, 1) + '%',
                }}
              />
            </div>
            <div className="es-progress-text">
              <strong>{progress.label}</strong>
              {progress.eta && <span>{progress.eta}</span>}
              {cancel && <span className="es-cancel">{cancel}</span>}
            </div>
          </div>
        ) : (
          action && <div className="es-action">{action}</div>
        )}
        {state === 'locked' && ask && !action && <div className="es-ask">{ask}</div>}
        {fine && <p className="es-fine">{fine}</p>}
        {reference && (
          <p className="es-fine es-code">
            <button
              type="button"
              title={reference.copyLabel}
              aria-label={reference.copyLabel + ': ' + reference.value}
              onClick={() => {
                // Copying is a convenience: the reference stays visible either way.
                navigator.clipboard?.writeText(reference.value).catch(() => undefined)
              }}
            >
              <code>{reference.text}</code>
            </button>
          </p>
        )}
        {parts && parts.length > 0 && !running && (
          <ul className="es-parts" aria-label={partsLabel}>
            {parts.map((part) => (
              <li
                key={part.key}
                className={part.failed ? 'failed' : part.ready ? 'ready' : ''}
                title={part.note}
              >
                <Icon name={part.failed ? 'close' : part.ready ? 'check' : 'plus'} />
                {part.label}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  )
}

// The small empty form of one card on a page that has data: the card's later
// shape faded and blurred behind one short sentence, no frame, icon or action.
// Every card of a page uses it, so one page never mixes empty forms.
export function CardEmpty({
  text,
  shape = 'rows',
  note,
  action,
}: {
  text: ReactNode
  shape?: 'rows' | 'line' | 'bars'
  /** @deprecated Ignored. Every card keeps the same height. */
  height?: number
  // One short sentence on what to do next.
  note?: ReactNode
  // One quiet way in, such as connecting the source the card reads.
  action?: ReactNode
}) {
  return (
    <div className="empty-state es-card">
      <div className="es-backdrop" aria-hidden="true" inert>
        {shape === 'rows' ? (
          <GhostRows rows={4} />
        ) : (
          <GhostShape kind={shape === 'bars' ? 'bars' : 'line'} />
        )}
      </div>
      {action || note ? (
        <div className="es-front es-card-text">
          <p>{text}</p>
          {note && <p className="es-card-note">{note}</p>}
          {action}
        </div>
      ) : (
        <p className="es-front es-card-text">{text}</p>
      )}
    </div>
  )
}

// Backdrop shapes. They carry the real labels and column heads of the area,
// values as a dash and lines instead of data.
export function GhostGrid({ columns, children }: { columns: string; children: ReactNode }) {
  return (
    <div className="ghost-grid" style={{ gridTemplateColumns: columns }}>
      {children}
    </div>
  )
}

function GhostBox({
  label,
  children,
  className = '',
}: {
  label: string
  children?: ReactNode
  className?: string
}) {
  return (
    <div className={'ghost-box ' + className}>
      <small>{label}</small>
      {children}
    </div>
  )
}

export function GhostKpis({ labels }: { labels: string[] }) {
  return (
    <div
      className="ghost-kpis"
      style={{ gridTemplateColumns: `repeat(${labels.length}, minmax(0, 1fr))` }}
    >
      {labels.map((label) => (
        <GhostBox key={label} label={label}>
          <b>—</b>
        </GhostBox>
      ))}
    </div>
  )
}

const LINE = 'M0 128 C80 120 120 104 200 100 S320 84 380 70 S520 46 600 32'
const BARS = [
  14, 22, 18, 30, 26, 20, 34, 28, 24, 38, 32, 26, 40, 36, 30, 44, 38, 34, 46, 42, 36, 48, 44, 50,
]

function GhostShape({ kind }: { kind: 'line' | 'bars' }) {
  return kind === 'bars' ? (
    <svg className="ghost-chart" viewBox="0 0 600 60" preserveAspectRatio="none">
      {BARS.map((h, i) => (
        <rect key={i} x={i * 25 + 3} y={60 - h} width="17" height={h} rx="2" />
      ))}
    </svg>
  ) : (
    <svg className="ghost-chart" viewBox="0 0 600 160" preserveAspectRatio="none">
      {[30, 70, 110, 150].map((y) => (
        <line key={y} x1="0" x2="600" y1={y} y2={y} />
      ))}
      <path className="area" d={LINE + ' L600 150 L0 150z'} />
      <path className="trace" d={LINE} />
    </svg>
  )
}

export function GhostChart({
  label,
  kind = 'line',
  short = false,
}: {
  label: string
  kind?: 'line' | 'bars'
  short?: boolean
}) {
  return (
    <GhostBox label={label} className={short ? 'short' : 'grow'}>
      <GhostShape kind={kind} />
    </GhostBox>
  )
}

export function GhostTable({
  label,
  columns,
  rows = 5,
  marks = false,
}: {
  label: string
  columns: string[]
  rows?: number
  marks?: boolean
}) {
  return (
    <GhostBox label={label} className="grow">
      <div
        className="ghost-head"
        style={{ gridTemplateColumns: `repeat(${columns.length}, minmax(0, 1fr))` }}
      >
        {columns.map((column) => (
          <span key={column}>{column}</span>
        ))}
      </div>
      <GhostRows rows={rows} marks={marks} />
    </GhostBox>
  )
}

function GhostRows({ rows, marks = false }: { rows: number; marks?: boolean }) {
  return (
    <div className="ghost-rows">
      {Array.from({ length: rows }, (_, i) => (
        <i key={i}>{marks && <b />}</i>
      ))}
    </div>
  )
}

export function GhostList({ label, rows = 5 }: { label: string; rows?: number }) {
  return (
    <GhostBox label={label} className="grow">
      <GhostRows rows={rows} />
    </GhostBox>
  )
}

export function GhostRing({ label }: { label: string }) {
  return (
    <GhostBox label={label} className="grow">
      <div className="ghost-ring">
        <svg viewBox="0 0 100 100">
          <circle cx="50" cy="50" r="38" />
        </svg>
        <b>—</b>
      </div>
    </GhostBox>
  )
}

export function GhostKanban({ columns }: { columns: string[] }) {
  return (
    <GhostGrid columns={`repeat(${columns.length}, minmax(0, 1fr))`}>
      {columns.map((column, i) => (
        <GhostBox key={column} label={column} className="grow">
          <div className="ghost-cards">
            {Array.from({ length: i === 2 ? 1 : 2 }, (_, n) => (
              <i key={n} />
            ))}
          </div>
        </GhostBox>
      ))}
    </GhostGrid>
  )
}

export function GhostMap({ label }: { label: string }) {
  return (
    <GhostBox label={label} className="grow">
      <div className="ghost-map">
        {Array.from({ length: 49 }, (_, i) => (
          <i key={i} />
        ))}
      </div>
    </GhostBox>
  )
}
