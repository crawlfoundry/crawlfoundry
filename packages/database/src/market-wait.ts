import { Client } from 'pg'

export const marketApplication = 'cf-market'
// The provider settings the market service opens and that give it work: the
// account that sells and the suggestion source of keyword research. Never the
// key of an AI model.
export const marketProviders = ['dataforseo', 'seranking', 'autocomplete'] as const
// Waits until the operator has stored one of these providers. One connection
// without queues keeps the process small. It carries the name of the market
// service, so the app knows that a purchase will be picked up.
export async function marketAccount(
  options: { url: string; epoch: string; policy: string },
  waiting: () => Promise<void>,
  ms = 5000,
) {
  const client = new Client({
    connectionString: options.url,
    application_name: marketApplication,
    connectionTimeoutMillis: 10000,
    statement_timeout: 20000,
  })
  let ready = false
  // A connection that ends between two checks must not end the process. The next check fails.
  client.on('error', () => undefined)
  await client.connect()
  try {
    // Settings are bound to the installation. A foreign epoch is refused here.
    await client.query("SELECT set_config('cf.epoch',$1,false),set_config('cf.policy',$2,false)", [
      options.epoch,
      options.policy,
    ])
    for (;;) {
      const { rows } = await client.query<{ found: boolean }>(
        // A link, also a former one, still has purchases to settle.
        `SELECT EXISTS(SELECT FROM jsonb_array_elements(app.provider_runtime()) p
         WHERE p->>'kind'=ANY($1::text[]))
         OR billing.connect_local_runtime(NULL) IS NOT NULL AS found`,
        [marketProviders],
      )
      if (rows[0]?.found) return
      if (!ready) await waiting()
      ready = true
      await new Promise((resolve) => setTimeout(resolve, ms))
    }
  } finally {
    await client.end()
  }
}
