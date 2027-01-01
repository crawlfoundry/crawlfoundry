import { useState } from 'react'
import { Button, Check, Dialog, Loading, Select } from '@crawlfoundry/ui'
import {
  comparedLimit,
  profileLimit,
  ProfilesPreview,
  ReviewsPreview,
} from '@crawlfoundry/contracts/agent/local-profiles'
import type { AskEvaluation } from '@crawlfoundry/contracts/evaluations'
import { Market } from '@crawlfoundry/contracts/keywords'
import type { LocalBusiness } from '@crawlfoundry/contracts/documents'
import { keyOf, type Saved } from './business-profiles-data.ts'
import { usePage } from './context.ts'
import { dayText } from './evaluations-api.ts'
import { EvaluationDialog } from './evaluation-purchase.tsx'
import { marketNames } from './keyword-dialogs.tsx'
import { BusinessDialog } from './maps-business.tsx'
import { Paged } from './paged.tsx'
import { useSiteOptions } from './site-options.ts'

const amounts = [0, 50, 100, 200] as const

function BusinessNote({ business }: { business: Saved }) {
  const { t, locale } = usePage()
  const state =
    business.measuredAt === null
      ? t('lpNotYet')
      : t('lpAt', { date: dayText(business.measuredAt, locale) })
  return <span className="sub">{[business.address, state].filter(Boolean).join(' · ')}</span>
}

// Adds a business to the saved ones: from a link, from the measured results or by a paid search.
export function AddBusiness({
  close,
  added,
}: {
  close: () => void
  added: (key: string, business: LocalBusiness) => void
}) {
  const { t } = usePage()
  const options = useSiteOptions().data
  const where = Market.pick({ market: true, language: true }).safeParse({
    market: options?.market,
    language: options?.language,
  }).data
  if (!where)
    return (
      <Dialog title={t('lpPickFirst')} closeLabel={t('close')} close={close}>
        <Loading label={t('loading')} />
      </Dialog>
    )
  return (
    <BusinessDialog
      {...where}
      listings={[]}
      close={close}
      pick={(business) => {
        const key = keyOf(business)
        if (key) added(key, business)
      }}
      removed={() => undefined}
    />
  )
}

// Up to four saved businesses stand beside the chosen one.
export function ChooseRivals({
  name,
  others,
  shown,
  close,
  add,
  take,
}: {
  // The chosen business.
  name: string
  others: Saved[]
  // The ones that stand beside it now.
  shown: string[]
  close: () => void
  add: () => void
  take: (rivals: Saved[]) => void
}) {
  const { t, site } = usePage()
  const [ticked, setTicked] = useState(shown)
  const rivals = others.filter(({ id }) => ticked.includes(id))
  const missing = site.canStart && rivals.some(({ measuredAt }) => measuredAt === null)
  return (
    <Dialog title={t('lpPick')} closeLabel={t('close')} close={close}>
      <div className="stack compact lp-choose">
        <p className="sub">{t('lpPickHint', { most: comparedLimit, name })}</p>
        {others.length ? (
          <Paged items={others} most={6} of="">
            {(shown) => (
              <ul>
                {shown.map((business) => (
                  <li key={business.id}>
                    <Check
                      label={business.name}
                      checked={ticked.includes(business.id)}
                      disabled={!ticked.includes(business.id) && ticked.length >= comparedLimit}
                      change={(on) =>
                        setTicked(
                          on ? [...ticked, business.id] : ticked.filter((id) => id !== business.id),
                        )
                      }
                    />
                    <BusinessNote business={business} />
                  </li>
                ))}
              </ul>
            )}
          </Paged>
        ) : (
          <p className="sub lp-none">{t('lpPickNone')}</p>
        )}
        <div className="actions lp-choose-end">
          {site.canStart && (
            <Button icon="plus" onClick={add}>
              {t('lpPickMore')}
            </Button>
          )}
          <Button variant="primary" disabled={!rivals.length} onClick={() => take(rivals)}>
            {t(missing ? 'lpTakeLoad' : 'lpTake')}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}

export type WantedProfiles = {
  // Whose profiles are ticked at first.
  ids: string[]
  reviews: (typeof amounts)[number]
}
// Profiles of several businesses and the newest reviews of the chosen one, with one price.
export function LoadProfiles({
  wanted,
  businesses,
  chosen,
  close,
  bought,
}: {
  wanted: WantedProfiles
  businesses: Saved[]
  chosen: Saved
  close: () => void
  bought: (orderId: string) => void
}) {
  const { t, locale } = usePage()
  const options = useSiteOptions().data
  const [ticked, setTicked] = useState(wanted.ids)
  const [reviews, setReviews] = useState<number>(wanted.reviews)
  const [market, setMarket] = useState<string>()
  const [language, setLanguage] = useState<string>()
  const languages = new Intl.DisplayNames(locale, { type: 'language' })
  const where = { market: market ?? options?.market, language: language ?? options?.language }
  const place = Market.pick({ market: true, language: true }).safeParse(where).data
  const profiles = ProfilesPreview.safeParse({ businessIds: ticked, ...where }).data
  const newest = ReviewsPreview.safeParse({ businessIds: [chosen.id], reviews, ...where }).data
  const asks: AskEvaluation[] = [
    ...(ticked.length && profiles ? [{ kind: 'local.profiles' as const, ...profiles }] : []),
    ...(reviews && newest ? [{ kind: 'local.reviews' as const, ...newest }] : []),
  ]
  // The chosen one first, then in the order of the list.
  const rows = [chosen, ...businesses.filter(({ id }) => id !== chosen.id)]
  const count = ticked.length
  return (
    <EvaluationDialog
      title={t('lpBuyTitle')}
      icon="place"
      ask={asks.length ? asks : null}
      missing={place ? t('lpBuyNothing') : undefined}
      subject={
        !count ? t('lpReviews') : reviews ? t('lpBuyBoth', { count }) : t('lpBuySubject', { count })
      }
      detail={t('lpBuyDetail')}
      close={close}
      bought={bought}
      aside={
        <>
          <div className="lp-amount" role="group" aria-label={t('lpBuyReviews', { name: chosen.name })}>
            <span>{t('lpBuyReviews', { name: chosen.name })}</span>
            <span className="table-quick">
              {amounts.map((amount) => (
                <Button
                  key={amount}
                  variant="ghost"
                  className="table-chip"
                  aria-pressed={reviews === amount}
                  onClick={() => setReviews(amount)}
                >
                  {amount ? amount.toLocaleString(locale) : t('lpBuyNone')}
                </Button>
              ))}
            </span>
          </div>
          {place ? (
            <div className="ev-fields">
              <Select
                label={t('trCountry')}
                value={place.market}
                options={marketNames(locale)}
                change={setMarket}
              />
              <Select
                label={t('trLanguage')}
                value={place.language}
                options={Market.shape.language.options.map((value) => ({
                  value,
                  label: languages.of(value) ?? value,
                }))}
                change={setLanguage}
              />
            </div>
          ) : (
            <Loading label={t('loading')} />
          )}
        </>
      }
    >
      <div className="lp-buy-list" role="group" aria-label={t('lpBuyBusinesses')}>
        <span>{t('lpBuyBusinesses')}</span>
        <Paged items={rows} most={6}>
          {(shown) => (
            <ul>
              {shown.map((business) => (
                <li key={business.id}>
                  <Check
                    label={business.name}
                    checked={ticked.includes(business.id)}
                    disabled={!ticked.includes(business.id) && count >= profileLimit}
                    change={(on) =>
                      setTicked(
                        on ? [...ticked, business.id] : ticked.filter((id) => id !== business.id),
                      )
                    }
                  />
                  <BusinessNote business={business} />
                </li>
              ))}
            </ul>
          )}
        </Paged>
        {count >= profileLimit && <p className="sub">{t('lpBuyLimit', { most: profileLimit })}</p>}
      </div>
    </EvaluationDialog>
  )
}
