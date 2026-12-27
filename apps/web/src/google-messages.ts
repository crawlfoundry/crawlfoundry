import type { GoogleReason } from '@crawlfoundry/contracts/provider-settings'

export const signInLabels = {
  cancelled: 'oauthCancelled',
  redirect_mismatch: 'oauthRedirect',
  invalid_client: 'oauthClient',
  check_unavailable: 'oauthCheckUnavailable',
  check_inconclusive: 'oauthCheckInconclusive',
  missing_refresh: 'oauthRefresh',
  missing_scope: 'oauthScope',
  client_changed: 'oauthChanged',
  grant_expired: 'oauthExpired',
  unavailable: 'oauthUnavailable',
  external_disabled: 'oauthExternal',
  not_tester: 'oauthTester',
  no_return: 'oauthNoReturn',
  other_account: 'oauthOther',
  search_console_disabled: 'oauthSearch',
  analytics_admin_disabled: 'oauthAdmin',
  analytics_data_disabled: 'oauthData',
} as const satisfies Record<GoogleReason, keyof typeof googleMessages>

export const googleMessages = {
  oauthCheckUnavailable: [
    'Versuche es später erneut, wenn der Anbieter wieder erreichbar ist.',
    'Try again later when the provider is available.',
  ],
  oauthCheckInconclusive: [
    'Prüfe Kennung und Schlüssel, weil der Anbieter das Paar nicht bestätigen konnte.',
    'Check the ID and secret because the provider could not confirm the pair.',
  ],
  oauthNoReturn: [
    'Falls Google dich nicht zurückleitet, prüfe die Rückgabeadresse, die Kennung und die Liste der Testkonten.',
    'If Google does not send you back, check the return address, client ID and list of test users.',
  ],
  oauthOther: [
    'Wähle das bisher verbundene Google-Konto oder füge das andere als neues Konto hinzu.',
    'Choose the Google account connected before, or add the other one as a new account.',
  ],
  oauthCancelled: ['Starte die abgebrochene Anmeldung erneut.', 'Start the cancelled sign-in again.'],
  oauthRedirect: [
    'Kopiere die Rückgabeadresse genau wie angezeigt.',
    'Copy the return address exactly as shown.',
  ],
  oauthClient: ['Prüfe die Kennung und den Schlüssel.', 'Check the client ID and secret.'],
  oauthRefresh: [
    'Melde dich erneut an und erlaube den dauerhaften Zugriff.',
    'Sign in again and allow long-term access.',
  ],
  oauthScope: [
    'Melde dich erneut an und erlaube den Lesezugriff.',
    'Sign in again and allow read access.',
  ],
  oauthChanged: [
    'Melde dich nach dem Wechsel der Kennung erneut an.',
    'Sign in again with the new client ID.',
  ],
  oauthExpired: ['Melde dich erneut an, um die Freigabe zu erneuern.', 'Sign in again to renew access.'],
  oauthTester: [
    'Trage das Konto bei Google als Testkonto ein.',
    'Add the account as a test user in Google.',
  ],
  oauthSearch: [
    'Schalte die Search Console im Google-Projekt ein.',
    'Enable Search Console in the Google project.',
  ],
  oauthAdmin: [
    'Schalte die Verwaltung von Analytics im Google-Projekt ein.',
    'Enable Analytics Admin in the Google project.',
  ],
  oauthData: [
    'Schalte den Datenabruf für Analytics im Google-Projekt ein.',
    'Enable Analytics Data in the Google project.',
  ],
  oauthUnavailable: ['Versuche die Anmeldung später erneut.', 'Try signing in again later.'],
  oauthExternal: [
    'Erlaube zuerst externe Dienste für diese Installation.',
    'Allow external services for this installation first.',
  ],
  gcAwaitingReport: [
    'Erster Abruf mit dem neuen Zugang steht aus.',
    'Waiting for the first report from the new account.',
  ],

  connections: ['Verbindungen', 'Connections'],
  gcOrgHintShort: ['Die Property wählst du je Website.', 'Choose the property per website.'],
  gcOrganization: ['Verbindungen der Organisation', 'Organization connections'],
  gcPropertyHint: [
    'Wähle die Search-Console-Property für diese Website.',
    'Choose the Search Console property for this website.',
  ],
  gcAnalyticsHint: [
    'Wähle Crawl Foundry Tracking oder einen eigenen Analysedienst.',
    'Choose Crawl Foundry tracking or your own analytics service.',
  ],
  gcDisabled: ['Modul ausgeschaltet', 'Module disabled'],
  gcLinked: ['Verbunden', 'Connected'],
  gcScope: ['Für diese Website', 'For this website'],
  gcAccountHint: [
    'Verbinde ein Konto oder verwende einen vorhandenen Zugang.',
    'Connect an account or use an existing one.',
  ],

  gcSetup: ['Google-Zugang einrichten', 'Set up Google access'],
  gcConnect: ['Mit Google verbinden', 'Connect with Google'],
  gcSoon: ['Google ist gleich wieder bereit', 'Google will be ready again in a moment'],
  gcSoonNote: [
    'Ein entfernter Zugang wird gerade abgemeldet. Das dauert nur ein paar Sekunden.',
    'An access you removed is being signed out. This takes only a few seconds.',
  ],
  gcOtherKept: [
    'Dein bisheriger Zugang bleibt bestehen. Melde dich mit dem verbundenen Konto an oder füge das andere hinzu.',
    'Your previous access stays in place. Sign in with the connected account or add the other one.',
  ],
  gcProperty: ['Property für {service}', 'Property for {service}'],
  gcPick: ['Property wählen', 'Choose a property'],
  gcSkip: ['Nicht verbinden', 'Do not connect'],
  gcCreate: ['Google-Konto hinzufügen', 'Add Google account'],
  gcOwnName: ['Google-Konto von {name}', 'Google account of {name}'],
  gcReachDomain: ['Ganze Domain mit allen Unterdomains', 'Whole domain with all subdomains'],
  gcReachHttps: [
    'Nur Adressen mit https:// auf genau diesem Host',
    'Only https:// pages on this exact host',
  ],
  gcReachHttp: ['Nur Adressen mit http:// ohne Verschlüsselung', 'Only unencrypted http:// pages'],
  gcReachPart: ['Nur der Bereich {path}', 'Only the section {path}'],
  gcReachAnalytics: ['Property {id}', 'Property {id}'],
  gcConfirm: ['Verbinden', 'Connect'],
  gcExpired: ['Zugriff abgelaufen oder widerrufen', 'Access expired or revoked'],
  gcExpiredOther: [
    'Zugriff abgelaufen. Die Person, die es verbunden hat, muss sich neu anmelden.',
    'Access expired. The person who connected it has to sign in again.',
  ],
  gcDown: ['Google ist gerade nicht erreichbar.', 'Google cannot be reached right now.'],
  gcQuota: [
    'Google lässt gerade keine weiteren Abrufe zu. Versuche es in einigen Minuten noch einmal.',
    'Google does not allow more requests right now. Try again in a few minutes.',
  ],
  gcApi: [
    'Bitte den Betreiber, den Zugang und die freigeschalteten Dienste bei Google zu prüfen.',
    'Ask the operator to check the Google sign-in and enabled services.',
  ],
  gcOdd: ['Google hat unerwartet geantwortet.', 'Google sent an unexpected answer.'],

  gcEdit: ['Konto bearbeiten', 'Edit account'],
  gcName: ['Name', 'Name'],
  gcShare: ['Mit den Website-Verwaltern von {name} teilen', 'Share with website managers in {name}'],
  gcSharing: [
    'Sie können mit diesem Zugang passende Properties für ihre Websites auswählen. Das gilt auch für künftige Verwalter.',
    'They can choose matching properties for their websites with this account. This also applies to future managers.',
  ],
  gcUnshared: [
    'Nur du kannst mit diesem Konto Websites verbinden und Daten abrufen.',
    'Only you can connect websites and load data with this account.',
  ],
  gcPrivate: ['Nur für mich', 'Only me'],
  gcShared: ['Geteilt', 'Shared'],
  gcBound: ['in Verwendung', 'in use'],
  gcFailure: ['Starte die Anmeldung bei Google erneut.', 'Try signing in to Google again.'],
  gcRemove: ['Zugang entfernen', 'Remove access'],
  gcRemoveHint: [
    'Den Zugang „{name}“ aus der Organisation entfernen? Der gespeicherte Schlüssel wird gelöscht. Die Freigabe bei Google kannst du in deinem Google-Konto widerrufen.',
    'Remove “{name}” from this organization? Its stored credential will be deleted. You can revoke the grant in your Google account.',
  ],
  gcAsk: [
    'Nur Personen mit Zugriff auf das verknüpfte Google-Konto können die Daten aktualisieren.',
    'Only people with access to the linked Google account can refresh this data.',
  ],
} as const
