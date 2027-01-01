import { useState } from 'react'
import { Button, Check, Field } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { matchPages, type ExportIndex } from './first-audit-files.ts'
import { Paged } from './paged.tsx'

export type ExportChoice = {
  include: string
  exclude: string
  unchecked: Set<string>
  // The first page in view.
  first: number
}
const initial: ExportChoice = { include: '', exclude: '', unchecked: new Set(), first: 0 }

export function ExportChooser({
  index,
  limit,
  previous,
  apply,
  size,
}: {
  index: ExportIndex
  limit: number
  previous: ExportChoice | undefined
  apply: (choice: ExportChoice, paths: Set<string>) => void
  size: (bytes: number) => string
}) {
  const { t } = usePage()
  const [choice, choose] = useState(previous ?? initial)
  const { include, exclude, unchecked, first } = choice
  const matches = matchPages(index, include, exclude)
  const selected = new Set(matches?.filter(([path]) => !unchecked.has(path)).map(([path]) => path))
  const valid = !!matches && selected.size <= limit
  const manual = unchecked.size > 0
  return (
    <fieldset className="fa-choice">
      <legend>{t('faChoosePages')}</legend>
      <div className="fa-patterns">
        <Field
          label={t('faInclude')}
          type="text"
          optional
          autoComplete="off"
          placeholder="/shop/*"
          value={include}
          change={(value) => choose({ ...initial, include: value, exclude })}
        />
        <Field
          label={t('faExclude')}
          type="text"
          optional
          autoComplete="off"
          placeholder="/shop/archiv/*"
          value={exclude}
          change={(value) => choose({ ...initial, include, exclude: value })}
        />
      </div>
      <p className="sub">
        {t('faPatternHint')} {manual && t('faRulesReset')}
      </p>
      {!matches ? (
        <p className="fa-error" role="alert">
          {t('faPatternError')}
        </p>
      ) : (
        <>
          <div className="feature-row split">
            <Button
              variant="link"
              disabled={!manual}
              onClick={() => choose({ ...choice, unchecked: new Set() })}
            >
              {t('faAllMatches')}
            </Button>
            <Button
              variant="link"
              disabled={selected.size <= 1}
              onClick={() =>
                choose({ ...choice, unchecked: new Set(matches.slice(1).map(([path]) => path)) })
              }
            >
              {t('faOnlyHome')}
            </Button>
          </div>
          <Paged
            items={matches}
            most={6}
            of={include + ' ' + exclude}
            start={first}
            turned={(next) => choose({ ...choice, first: next })}
          >
            {(shown) => (
              <ul className="fa-paths">
                {shown.map(([path, file]) => (
                  <li key={path}>
                    <Check
                      label={path === '/' ? t('faScopeHome') : decodeURIComponent(path)}
                      checked={selected.has(path)}
                      disabled={path === '/'}
                      change={(checked) => {
                        const next = new Set(unchecked)
                        if (checked) next.delete(path)
                        else next.add(path)
                        choose({ ...choice, unchecked: next })
                      }}
                    />
                    <span className="sub">{size(file.size)}</span>
                  </li>
                ))}
              </ul>
            )}
          </Paged>
          <div role="status">
            <strong>
              {t('faPathCount', { selected: selected.size, count: index.pages.length, limit })}
            </strong>
            {!valid ? (
              <p className="fa-error">{t('faRangeError', { limit })}</p>
            ) : matches.length === 1 && index.pages.length > 1 ? (
              <p className="sub">{t('faNoMatch')}</p>
            ) : null}
          </div>
          <Button icon="check" disabled={!valid} onClick={() => apply(choice, selected)}>
            {t('faApply')}
          </Button>
        </>
      )}
    </fieldset>
  )
}
