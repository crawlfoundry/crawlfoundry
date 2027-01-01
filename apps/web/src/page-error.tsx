import { Component, useState, type ReactNode } from 'react'
import { shortReference } from '@crawlfoundry/contracts/errors'
import { Button, Notice, Panel } from '@crawlfoundry/ui'
import { RequestError } from './api-response.ts'
import type { Shell } from './context.ts'
import { reloadPage } from './draft.ts'

export function PageError({ t }: Pick<Shell, 't'>) {
  // Attach a local reference to the problem report. Never render exception text.
  const [reference] = useState(() => {
    const problem = new RequestError('internal_error', crypto.randomUUID())
    return shortReference(problem.id!)
  })
  return (
    <Panel>
      <Notice
        alert
        title={t('pageBroken')}
        description={
          <>
            {t('pageAgain')} <code>{t('fvReference', { id: reference })}</code>
          </>
        }
        action={<Button onClick={reloadPage}>{t('reload')}</Button>}
      />
    </Panel>
  )
}

type Props = Pick<Shell, 't'> & { address: string; children: ReactNode }
export class ContentBoundary extends Component<Props> {
  override state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  override componentDidUpdate(previous: Props) {
    if (this.state.failed && previous.address !== this.props.address) this.setState({ failed: false })
  }

  override render() {
    return this.state.failed ? <PageError t={this.props.t} /> : this.props.children
  }
}
