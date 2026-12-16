import { useState } from 'react'
import { Badge, Button, Dialog, Icon, Panel, Values } from '@crawlfoundry/ui'
import { usePage } from './context.ts'

// The isolated Alpenrad example uses the searches and positions from docs/ui-preview.html.
const examples = [
  {
    domain: 'radhaus-lindner.de',
    description: 'dmRegional',
    shared: 212,
    hint: 'dmLead',
    tone: 'amber',
    term: 'e-bike leasing arbeitnehmer',
    volume: 8100,
    own: null,
    rival: 6,
  },
  {
    domain: 'velo-magazin.de',
    description: 'dmMagazine',
    shared: 97,
    hint: 'dmGuides',
    tone: 'neutral',
    term: 'e-bike leasing rechner',
    volume: 6600,
    own: 5,
    rival: 4,
  },
  {
    domain: 'leasingrad24.de',
    description: 'dmLeasing',
    shared: null,
    hint: null,
    tone: 'neutral',
    term: 'e-bike leasing rechner',
    volume: 6600,
    own: 5,
    rival: 2,
  },
  {
    domain: 'zweirad-sommer.de',
    description: null,
    shared: 164,
    hint: 'dmAhead',
    tone: 'teal',
    term: null,
  },
] as const

export function DomainExamples({ insert }: { insert: (domain: string) => void }) {
  const { t, locale } = usePage()
  const [detail, show] = useState<(typeof examples)[number]>()
  const [regional, magazine, , shop] = examples
  return (
    <div className="feature-pair dm-examples">
      <Panel title={t('dmExamples')} tools={<Badge icon="eye">{t('dmSample')}</Badge>}>
        <div className="feature-list">
          {examples.map(
            (item) =>
              item.description && (
                <Button key={item.domain} variant="row" icon="search" onClick={() => show(item)}>
                  <span>
                    {item.domain}
                    <span className="sub">{t(item.description)}</span>
                  </span>
                  <Icon name="next" />
                </Button>
              ),
          )}
        </div>
      </Panel>
      <Panel title={t('dmSuggestedSample')}>
        <div className="feature-list">
          {[regional, shop, magazine].map((item) => (
            <Button key={item.domain} variant="row" onClick={() => show(item)}>
              <span>
                {item.domain}
                <span className="sub">
                  <Badge tone={item.tone}>{t(item.hint)}</Badge>{' '}
                  {t('dmTogether', { count: item.shared })}
                </span>
              </span>
              <Icon name="next" />
            </Button>
          ))}
        </div>
      </Panel>
      {detail && (
        <Dialog title={detail.domain} closeLabel={t('close')} close={() => show(undefined)}>
          <div className="stack">
            <div className="feature-row">
              <Badge icon="eye">{t('dmSample')}</Badge>
              {detail.description && t(detail.description)}
            </div>
            <p>{t('dmPreviewNote')}</p>
            {detail.shared !== null && (
              <div className="feature-row">
                <strong>{t('dmTogether', { count: detail.shared })}</strong>
                <Badge tone={detail.tone}>{t(detail.hint)}</Badge>
              </div>
            )}
            {detail.term && (
              <Panel title={detail.term}>
                <Values
                  items={[
                    {
                      label: 'alpenrad.de',
                      icon: 'globe',
                      value: detail.own === null ? t('kwMiss') : t('kwPosition') + ' ' + detail.own,
                    },
                    {
                      label: detail.domain,
                      icon: 'target',
                      value: t('kwPosition') + ' ' + detail.rival,
                    },
                    {
                      label: t('kwVolume'),
                      icon: 'search',
                      value: detail.volume.toLocaleString(locale),
                    },
                  ]}
                />
              </Panel>
            )}
            <div className="actions end">
              <Button
                icon="search"
                onClick={() => {
                  show(undefined)
                  insert(detail.domain)
                }}
              >
                {t('dmInsert')}
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </div>
  )
}
