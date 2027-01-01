import './module-settings.css'
import './chat-settings.css'
import { useQuery } from '@tanstack/react-query'
import { chatLimits, ChatSettings } from '@crawlfoundry/contracts/chat'
import { canAdminister, type Organization } from '@crawlfoundry/contracts/organization'
import { Button, Panel, Select, Switch } from '@crawlfoundry/ui'
import { useChatChange, useChatOptions, type ChatChange, type Options } from './chat-options.ts'
import { chatTierQuery } from './chat-state.ts'
import { usePage } from './context.ts'
import type { Label, Translate } from './messages.ts'
import { euro } from './order-money.tsx'
import { SettingRow, SettingsSection } from './site-settings-form.tsx'

// Questions about websites belong to the organization: whether, with which models, for how much
// and for how long. Where no model can answer, nothing of it shows: the switch would do nothing.

const modelName = (t: Translate, name: string) =>
  name === 'personal' ? t('chatPersonal') : name === 'local' ? t('chatLocal') : name

export function ChatPanel({ org }: { org: Organization }) {
  const query = useChatOptions(org)
  const options = query.data
  if (!canAdminister(org) || query.isError || !options) return null
  if (!options.usable.length && !options.enabled) return null
  return <Rows org={org} options={options} />
}

function Rows({ org, options: known }: { org: Organization; options: Options }) {
  const { t, locale } = usePage()
  const { change, command, options: now } = useChatChange(org, known)
  const { usable } = now
  const amounts = (cents: readonly number[], current: number) =>
    [...new Set([...cents, current])]
      .sort((a, b) => a - b)
      .map((value) => ({ value: String(value), label: euro(value, locale) }))
  const choices = (current: string) =>
    [...new Set([...usable, current])].map((value) => ({ value, label: modelName(t, value) }))
  const row = (
    label: Label,
    text: Label,
    value: string,
    options: { value: string; label: string }[],
    pick: (value: string) => ChatChange,
  ) => (
    <li>
      <div>
        <strong>{t(label)}</strong>
        <span className="sub">{t(text)}</span>
      </div>
      <Select
        label={t(label)}
        value={value}
        options={options}
        disabled={command.pending}
        change={(next) => change(pick(next))}
      />
    </li>
  )
  const tier = (name: 'fast' | 'deep') =>
    row(
      name === 'fast' ? 'chatFast' : 'chatDeep',
      now.enabled && !command.pending && !now.ready[name]
        ? 'chatPause'
        : name === 'fast'
          ? 'chatFastText'
          : 'chatDeepText',
      now[name],
      choices(now[name]),
      (value) => ({ [name]: value }),
    )
  return (
    <Panel
      className="modules chat-options"
      title={
        <>
          {t('chatSettings')}
          <span className="sub">{t('chatSettingsText')}</span>
        </>
      }
    >
      <ul className="module-rows">
        <li data-off={!now.enabled || undefined}>
          <div>
            <label htmlFor="chat-enabled">{t('chatAllow')}</label>
            <span className="sub">{t(now.enabled ? 'chatOnText' : 'chatOffText')}</span>
          </div>
          <Switch
            id="chat-enabled"
            on={now.enabled}
            disabled={command.pending || (!now.enabled && !usable.length)}
            change={() => change({ enabled: !now.enabled })}
          />
        </li>
        {tier('fast')}
        {tier('deep')}
        {row(
          'chatCap',
          'chatCapText',
          String(now.conversationCents),
          amounts([10, 25, 50, chatLimits.conversationCents], now.conversationCents),
          (value) => ({ conversationCents: Number(value) }),
        )}
        {row(
          'chatMonth',
          'chatMonthText',
          String(now.organizationMonthlyCents),
          amounts([500, 1000, chatLimits.organizationMonthlyCents], now.organizationMonthlyCents),
          (value) => ({ organizationMonthlyCents: Number(value) }),
        )}
        {row(
          'chatKeep',
          'chatKeepText',
          String(now.retentionDays),
          [30, 90, 365].map((days) => ({ value: String(days), label: t('chatDays', { days }) })),
          (value) => ({ retentionDays: ChatSettings.shape.retentionDays.parse(Number(value)) }),
        )}
      </ul>
      {command.problem}
    </Panel>
  )
}

// A website only shows what holds for it. The switch belongs to the organization.
export function SiteChat({ org }: { org: Organization | undefined }) {
  const { t, data, site, go, href } = usePage()
  const { data: tiers } = useQuery(chatTierQuery(data.identity.session, site))
  if (!tiers?.length) return null
  const target = { org: site.organizationId, s: 'modules' } as const
  return (
    <SettingsSection title={t('chatSite')} subtitle={t('chatSiteText')}>
      <SettingRow
        label={t('chatAllow')}
        value={tiers.map((tier) => t(tier === 'fast' ? 'chatFast' : 'chatDeep')).join(', ')}
        action={
          org &&
          canAdminister(org) && (
            <Button
              icon="settings"
              href={href('/org/einstellungen', target)}
              onClick={() => go('/org/einstellungen', target)}
            >
              {t('chatSiteChange')}
            </Button>
          )
        }
      />
    </SettingsSection>
  )
}
