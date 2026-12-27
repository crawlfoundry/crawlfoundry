import type { ProviderSettings } from '@crawlfoundry/contracts/provider-settings'
import type { CheckTone, Status } from './backup-state.ts'
import type { Label } from './messages.ts'

// The commands that bring a service back.
export type ServiceHelp = 'start' | 'crawl' | 'site'
export type ServiceView = { state: Label; tone: CheckTone; text: Label; help?: ServiceHelp }

const down = (text: Label): ServiceView => ({ state: 'syDown', tone: 'red', text, help: 'start' })
const runs = (text: Label): ServiceView => ({ state: 'running', tone: 'teal', text })

export function renderingView(providers: ProviderSettings | undefined, worker: boolean): ServiceView {
  if (!providers) return { state: 'adUnread', tone: 'amber', text: 'syUnreadText' }
  const state = providers.renderer
  if (state === 'ready')
    return worker
      ? { state: 'syOn', tone: 'teal', text: 'syRenderText' }
      : { state: 'adUnread', tone: 'amber', text: 'syAfterJobs' }
  if (state === 'stopped') return down('syRenderStopped')
  if (state === 'off') return { state: 'syOff', tone: 'neutral', text: 'syRenderOff' }
  if (state === 'missing' || !state)
    return { state: 'syRenderMissing', tone: 'neutral', text: 'syRenderLater' }
  const reason = {
    cpu: 'syRenderCpu',
    memory: 'syRenderMemory',
    disk: 'syRenderDisk',
    platform: 'syRenderPlatform',
    sandbox: 'syRenderSandbox',
  } as const
  return { state: 'syRenderHost', tone: 'neutral', text: reason[state] }
}

// Only a running worker confirms the other services. Its silence says nothing about them.
export function serviceViews({
  worker,
  browser,
  diagnostics,
}: Status): Record<'jobs' | 'crawls' | 'preview', ServiceView> {
  const unknown: ServiceView = { state: 'adUnread', tone: 'amber', text: 'syAfterJobs' }
  const crawls = diagnostics?.crawl ?? browser
  // Crawls only run without a preview. A former one leaves the address of its website behind.
  const site = crawls ? null : (diagnostics?.preview ?? null)
  return {
    jobs: worker ? runs('syJobsText') : down('syJobsDown'),
    crawls: !worker
      ? unknown
      : !browser
        ? down('syCrawlsDown')
        : crawls
          ? runs('syCrawlsText')
          : site !== null
            ? { state: 'syPaused', tone: 'neutral', text: 'syCrawlsRest', help: 'site' }
            : { state: 'syOff', tone: 'amber', text: 'syCrawlsOffDo', help: 'crawl' },
    preview:
      site === null
        ? { state: 'prvOff', tone: 'neutral', text: 'syPreviewNone' }
        : !worker
          ? unknown
          : site
            ? runs('syPreviewText')
            : down('syRestart'),
  }
}
