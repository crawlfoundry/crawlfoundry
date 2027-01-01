import { cloudBinding } from '@crawlfoundry/core/cloud-metrics'
import type { ServerOptions } from './app.ts'

// Which combinations of real and simulated services one installation may start with.
export function checkSimulations(options: ServerOptions, allowed: URL) {
  const { demo } = options
  if (options.simulatePayments && (!demo || allowed.hostname !== '127.0.0.1'))
    throw new Error('Sample payments require the disposable loopback demo')
  if (options.payments && allowed.hostname !== '127.0.0.1')
    throw new Error('Simulated payment providers require a loopback installation')
  if (options.simulateMarketSeries && (!demo || allowed.hostname !== '127.0.0.1'))
    throw new Error('Simulated domain schedules require the disposable loopback demo')
}

export function serverConnect(options: ServerOptions, allowed: URL) {
  const { connect, connectTest, providers, demo } = options
  const mode = options.db.serviceMode ?? 'selfhost'
  if (
    (options.cloudCard && !cloudBinding(options.cloudCard, options.db, allowed.origin)) ||
    (options.connectDisabled
      ? connect || !mode.startsWith('connect-')
      : connect
        ? mode !== 'connect-' + connect.side
        : mode.startsWith('connect-')) ||
    (mode !== 'selfhost' &&
      (connectTest || demo || providers?.marketSupplier || providers?.keywordRates)) ||
    (mode === 'cloud' && (allowed.protocol !== 'https:' || providers?.marketLibrary))
  )
    throw new Error('Invalid market configuration for this installation')
  if (
    (connectTest &&
      (!connectTest.simulated ||
        !demo ||
        providers ||
        allowed.hostname !== '127.0.0.1' ||
        allowed.protocol !== 'http:')) ||
    providers?.keywordRates?.connectTest
  )
    throw new Error('Connect requires a separate disposable loopback test profile')
  if (
    connect &&
    (connect.simulated ||
      connectTest ||
      demo ||
      providers?.marketSupplier ||
      providers?.keywordRates ||
      allowed.protocol !== 'https:')
  )
    throw new Error('Invalid live Connect installation')
  return connect ?? connectTest
}
