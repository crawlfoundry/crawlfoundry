// Well-known services for addresses that vanish after minutes. The account still
// works, only the welcome gift waits for the operator (billing.start_welcome).
const services = new Set(
  `10minutemail.com 10minutemail.net 20minutemail.com 33mail.com anonbox.net burnermail.io byom.de
  discard.email discardmail.com discardmail.de dispostable.com dropmail.me emailondeck.com emailtemp.org
  fakeinbox.com fakemail.net fakemailgenerator.com getairmail.com getnada.com grr.la guerrillamail.biz
  guerrillamail.com guerrillamail.de guerrillamail.info guerrillamail.net guerrillamail.org
  guerrillamailblock.com harakirimail.com inboxbear.com inboxkitten.com incognitomail.org jetable.org
  mail-temp.com mail.tm mail7.io mailcatch.com maildrop.cc mailexpire.com mailinator.com mailinator.net
  mailnesia.com mailnull.com mailsac.com mintemail.com minuteinbox.com moakt.com mohmal.com mytemp.email
  nada.email sharklasers.com spam4.me spambog.com spambog.de spamex.com spamfree24.org spamgourmet.com
  temp-mail.io temp-mail.org tempail.com tempinbox.com tempmail.com tempmail.de tempmail.dev tempmail.net
  tempmailo.com tempr.email throwawaymail.com trash-mail.com trash-mail.de trashmail.com trashmail.de
  trashmail.net trbvm.com tmpmail.net tmpmail.org wegwerfemail.de wegwerfmail.de wegwerfmail.net
  wegwerfmail.org yopmail.com yopmail.fr yopmail.net`.split(/\s+/),
)
export function throwaway(email: string) {
  const parts = email
    .slice(email.lastIndexOf('@') + 1)
    .toLowerCase()
    .split('.')
  // Many of them hand out subdomains too.
  return parts.some((_, at) => services.has(parts.slice(at).join('.')))
}
