import { useState } from 'react'
import { Button, Dialog, Field } from '@crawlfoundry/ui'
import { LookColor, TagName, type KeywordTag } from '@crawlfoundry/contracts/keywords'
import { RequestError } from './api.ts'
import { managesSite } from './automation-api.ts'
import { usePage } from './context.ts'
import { useCommand, useSiteQuery } from './feature-state.tsx'
import { colorKey } from './keyword-lists-dialogs.tsx'
import { Paged } from './paged.tsx'
import { useBinned } from './trash-api.ts'

export function useKeywordTags(enabled = true) {
  const { client, site } = usePage()
  return useSiteQuery(
    ['keyword-tags'],
    async (signal) => {
      const res = await client.keywordTags(signal)
      if (res.workspaceId !== site.workspaceId) throw new RequestError('forbidden')
      return res
    },
    enabled,
  )
}

export function Swatches({
  value,
  change,
  label,
}: {
  value: LookColor
  change: (c: LookColor) => void
  label: string
}) {
  const { t } = usePage()
  return (
    <span className="kld-colors compact" role="group" aria-label={label}>
      {LookColor.options.map((c) => (
        <Button
          variant="ghost"
          key={c}
          className={'kld-swatch look-' + c}
          aria-pressed={value === c}
          aria-label={t('klColorNamed', { color: t(colorKey[c]) })}
          onClick={() => change(c)}
        />
      ))}
    </span>
  )
}

// The tag catalog: color, name and use of every tag. Renaming or deleting a tag
// changes every keyword that carries it.
export function TagsDialog({
  tags,
  canEdit,
  close,
  done,
}: {
  tags: KeywordTag[]
  canEdit: boolean
  close: () => void
  // Without a message the change is announced elsewhere.
  done: (message?: string) => void
}) {
  const { t, client, locale, data, site } = usePage()
  const canDelete = managesSite(data, site)
  const command = useCommand('kw-tags')
  const binned = useBinned()
  const [name, setName] = useState('')
  const [color, setColor] = useState<LookColor>('blue')
  // The new one comes into view, wherever its name puts it.
  const [created, create] = useState<string>()
  const place = tags.findIndex((tag) => tag.name === created)
  const added = place < 0 ? undefined : place
  const [editing, edit] = useState<{ id: KeywordTag['id']; name: string }>()
  const valid = TagName.safeParse(name.trim()).success
  return (
    <Dialog
      title={t('klTagsManage')}
      closeLabel={t('close')}
      close={close}
      dismissible
      settled={!name && !editing}
    >
      <div className="ktg">
        <Paged items={tags} most={8} of="" at={added}>
          {(shown) => (
            <ul className="ktg-list">
              {shown.map((tag) => (
                <li key={tag.id} data-editing={editing?.id === tag.id || undefined}>
                  <Swatches
                    value={tag.color}
                    label={t('klTagColor', { tag: tag.name })}
                    change={(next) =>
                      canEdit &&
                      command.run(
                        () => client.updateKeywordTag(tag.id, { color: next }),
                        () => undefined,
                      )
                    }
                  />
                  {editing?.id === tag.id ? (
                    <form
                      className="ktg-rename"
                      onSubmit={(e) => {
                        e.preventDefault()
                        const next = editing.name.trim()
                        if (!TagName.safeParse(next).success) return
                        command.run(
                          () => client.updateKeywordTag(tag.id, { name: next }),
                          () => {
                            edit(undefined)
                            done(t('klTagRenamed', { name: next }))
                          },
                        )
                      }}
                    >
                      <Field
                        type="text"
                        label={t('klTagName')}
                        value={editing.name}
                        maxLength={40}
                        change={(v) => edit({ id: tag.id, name: v })}
                      />
                      <Button
                        type="submit"
                        variant="primary"
                        icon="done"
                        aria-label={t('klApply')}
                        className="icon-only"
                      />
                    </form>
                  ) : (
                    <span className="ktg-name">
                      <i className={'kr-dot look-' + tag.color} />
                      {tag.name}
                    </span>
                  )}
                  <span className="kr-count" title={t('klTagUse', { count: tag.count })}>
                    {tag.count.toLocaleString(locale)}
                  </span>
                  {canEdit && (
                    <span className="ktg-actions">
                      <Button
                        variant="ghost"
                        icon="edit"
                        className="icon-only"
                        aria-label={t('klTagRename', { tag: tag.name })}
                        onClick={() => edit({ id: tag.id, name: tag.name })}
                      />
                      {canDelete && (
                        <Button
                          variant="ghost"
                          icon="trash"
                          className="icon-only"
                          aria-label={t('klTagDelete', { tag: tag.name })}
                          onClick={() =>
                            command.run(
                              () => client.deleteKeywordTag(tag.id),
                              () => {
                                binned({ kind: 'keywords.tag', items: [tag.id], name: tag.name })
                                done()
                              },
                            )
                          }
                        />
                      )}
                    </span>
                  )}
                </li>
              ))}
              {tags.length === 0 && <li className="sub">{t('klNoTags')}</li>}
            </ul>
          )}
        </Paged>
        {canEdit && (
          <form
            className="ktg-new"
            onSubmit={(e) => {
              e.preventDefault()
              if (!valid) return
              command.run(
                () => client.createKeywordTag({ name: name.trim(), color }),
                () => {
                  setName('')
                  create(name.trim())
                  done(t('klTagCreated', { name: name.trim() }))
                },
              )
            }}
          >
            <Field type="text" label={t('klTagNew')} value={name} maxLength={40} change={setName} />
            <Swatches value={color} change={setColor} label={t('klColor')} />
            <Button type="submit" icon="plus" disabled={!valid || command.pending}>
              {t('klTagAdd')}
            </Button>
          </form>
        )}
        {command.problem}
      </div>
    </Dialog>
  )
}
