import './admin-market.css'
import type { ProviderSettings } from '@crawlfoundry/contracts/provider-settings'
import { Button, Notice } from '@crawlfoundry/ui'
import { marketCommands } from './market-commands.ts'
import type { Translate } from './messages.ts'

// Data can only be bought while its service runs. Nobody can start it from here,
// so the notice names the command for the server.
export function MarketNotice({
  t,
  market,
  busy,
  refresh,
}: {
  t: Translate
  market: ProviderSettings['market']
  busy: boolean
  refresh: () => void
}) {
  if (!market || market === 'ready') return null
  return (
    <div className="ad-market">
      <Notice
        tone="red"
        title={t('adMarketDown')}
        description={t(market === 'stopped' ? 'adMarketStopped' : 'adMarketMissing')}
        action={
          <Button icon="refresh" disabled={busy} onClick={refresh}>
            {t('adRefresh')}
          </Button>
        }
      />
      <code>{marketCommands[market]}</code>
      <p className="hint">
        {t('adMarketWhere')}
        {market === 'missing' && ' ' + t('adMarketReplaces')}
      </p>
    </div>
  )
}
