// Texts of failures shown inside a content frame (docs/adr/0013-errors.md).
// Combine the retry button with esPrice and esFree from empty-state-messages:
// t('esPrice', { label: t('retry'), price: t('esFree') }) gives "Retry · free".
export const failureMessages = {
  fvReference: ['Referenz {id}', 'Reference {id}'],
  fvCopyReference: ['Referenz kopieren', 'Copy reference'],
  fvRetryAfter: [
    'Versuche es in {seconds, plural, one {# Sekunde} other {# Sekunden}} erneut.',
    'Try again in {seconds, plural, one {# second} other {# seconds}}.',
  ],
  fvOperatorInformed: [
    'Die Installation kann das gerade nicht ausführen. Der Betreiber ist informiert.',
    'This installation cannot do this right now. The operator has been informed.',
  ],
  fvOperatorFix: ['Einstellungen des Anbieters öffnen', 'Open supplier settings'],
  fvWait: [
    'Der Dienst ist gerade ausgelastet. Es geht gleich automatisch weiter.',
    'The service is busy right now. It continues automatically shortly.',
  ],
  fvAttached: [
    'Angehängt: {code} · Referenz {id} · {time}',
    'Attached: {code} · reference {id} · {time}',
  ],
} as const
