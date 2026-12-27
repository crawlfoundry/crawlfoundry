import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Button, Dialog, Icon, Segments } from '@crawlfoundry/ui'
import { api } from './api.ts'
import { commandLine, type Command } from './command-line.ts'
import { useSessionPage } from './context.ts'
import { docsLink, type DocsPage } from './docs-links.ts'
import type { Label } from './messages.ts'
import { CopyButton } from './program-copy.tsx'

export const useCapabilities = () =>
  useQuery({ queryKey: ['capabilities'], queryFn: api.capabilities, staleTime: Infinity })

export function GuideLink({ page }: { page: DocsPage }) {
  const { t, locale } = useSessionPage()
  return (
    <a className="btn link" href={docsLink(page, locale)} target="_blank" rel="noreferrer">
      <Icon name="external" />
      {t('syGuide')}
    </a>
  )
}

// The same command for both kinds of installation, ready to copy.
export function CommandLines({ commands, guide }: { commands: Command[]; guide: DocsPage }) {
  const { t } = useSessionPage()
  const [way, choose] = useState<'package' | 'image'>('package')
  const release = useCapabilities().data?.release ?? 'VERSION'
  return (
    <div className="stack compact sy-command">
      <Segments
        label={t('syWay')}
        value={way}
        options={[
          { value: 'package', label: t('syWayPackage') },
          { value: 'image', label: t('syWayImage') },
        ]}
        change={choose}
      />
      {commands.map((command) => {
        const line = commandLine(command, way === 'image' ? release : undefined)
        return (
          <span className="va-give" key={line}>
            <code>{line}</code>
            <CopyButton text={line} about={t('syCommandStep')} t={t} />
          </span>
        )
      })}
      <p className="hint">
        {t(way === 'package' ? 'syWherePackage' : 'syWhereImage')}{' '}
        <code className="sy-option">{way === 'package' ? '--home' : '--name'}</code>
      </p>
      <GuideLink page={guide} />
    </div>
  )
}

export type ServerHelp = 'start' | 'backup' | 'crawl' | 'site'
const helps: Record<ServerHelp, { title: Label; text: Label; commands: string[]; guide: DocsPage }> = {
  start: { title: 'syDoStart', text: 'syDoStartText', commands: ['start'], guide: 'services' },
  backup: {
    title: 'syDoBackup',
    text: 'syDoBackupText',
    commands: ['backup-auto'],
    guide: 'backup',
  },
  crawl: {
    title: 'syDoCrawl',
    text: 'syDoCrawlText',
    commands: ['crawler --enable'],
    guide: 'crawls',
  },
  site: {
    title: 'syDoSite',
    text: 'syDoSiteText',
    commands: ['site --disable', 'crawler --enable'],
    guide: 'preview',
  },
}

export function HelpButton({ about, open }: { about: string; open: () => void }) {
  const { t } = useSessionPage()
  return (
    <Button aria-label={`${t('syHow')}: ${about}`} onClick={open}>
      {t('syHow')}
    </Button>
  )
}
export function ServerCommand({ help, close }: { help: ServerHelp; close: () => void }) {
  const { t } = useSessionPage()
  const { title, text, commands, guide } = helps[help]
  return (
    <Dialog title={t(title)} closeLabel={t('close')} close={close} dismissible settled>
      <div className="stack">
        <p>{t(text)}</p>
        <CommandLines commands={commands} guide={guide} />
        <div className="actions end">
          <Button variant="primary" onClick={close}>
            {t('vaFinish')}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}
