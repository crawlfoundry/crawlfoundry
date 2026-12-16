import { FieldHint, type StructuredFacts } from '@crawlfoundry/contracts/evidence'
import { Badge } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import type { Label } from './messages.ts'

const explain = {
  'Product.name': 'auFieldProductName',
  'Product.offers': 'auFieldProductOffers',
  'Product.offers.price': 'auFieldProductOffersPrice',
  'Product.offers.priceCurrency': 'auFieldProductOffersPriceCurrency',
  'BreadcrumbList.itemListElement': 'auFieldBreadcrumbListItemListElement',
  'BreadcrumbList.position': 'auFieldBreadcrumbListPosition',
  'BreadcrumbList.name': 'auFieldBreadcrumbListName',
  'BreadcrumbList.item': 'auFieldBreadcrumbListItem',
  'Event.name': 'auFieldEventName',
  'Event.location': 'auFieldEventLocation',
  'Event.startDate': 'auFieldEventStartDate',
  'Event.previousStartDate': 'auFieldEventPreviousStartDate',
  'Recipe.name': 'auFieldRecipeName',
  'Recipe.image': 'auFieldRecipeImage',
  'VideoObject.name': 'auFieldVideoObjectName',
  'VideoObject.thumbnailUrl': 'auFieldVideoObjectThumbnailUrl',
  'VideoObject.uploadDate': 'auFieldVideoObjectUploadDate',
  'LocalBusiness.name': 'auFieldLocalBusinessName',
  'LocalBusiness.address': 'auFieldLocalBusinessAddress',
} as const satisfies Record<FieldHint, Label>

export function ProfileDetails({ facts }: { facts: StructuredFacts }) {
  const { t, locale } = usePage()
  const data = facts.profiles
  if (!data) return <p className="audit-foot sub">{t('auFieldSupported')}</p>
  return (
    <section className="audit-field-notes">
      <h3>{t('auFieldVersion', { version: data.version })}</h3>
      <dl>
        <div>
          <dt>{t('auFieldChecked')}</dt>
          <dd>{data.checked.toLocaleString(locale)}</dd>
        </div>
        <div>
          <dt>{t('auFieldAffected')}</dt>
          <dd>{data.checked || data.affected ? data.affected.toLocaleString(locale) : '–'}</dd>
        </div>
        <div>
          <dt>{t('auFieldLimited')}</dt>
          <dd>{data.limited.toLocaleString(locale)}</dd>
        </div>
      </dl>
      {data.affected > 0 ? (
        <ul aria-label={t('auFieldHeading')}>
          {FieldHint.options.map((key) => {
            const count = data.hints[key]
            return count ? (
              <li key={key}>
                <div>
                  <bdi>{key}</bdi>
                  <Badge tone="amber">{t('auFieldInstances', { count })}</Badge>
                </div>
                <p>{t(explain[key])}</p>
              </li>
            ) : null
          })}
        </ul>
      ) : (
        data.checked > 0 && data.limited === 0 && <p>{t('auFieldNoNotice')}</p>
      )}
      {data.limited > 0 && <p>{t('auFieldUnresolved')}</p>}
      <p className="sub">{t('auFieldWhy')}</p>
    </section>
  )
}
