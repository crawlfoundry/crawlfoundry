import { orderMessages } from './order-messages.ts'
import { purchasePreviewMessages } from './purchase-preview-messages.ts'
import { placeMessages } from './place-messages.ts'
import { localVolumeMessages } from './local-volume-messages.ts'
import { connectMessages } from './connect-messages.ts'
import { translate, type Texts } from './translator.ts'
export type Locale = 'de' | 'en'
import { marketMessages } from './market-messages.ts'
import { documentRemovalMessages } from './document-removal-messages.ts'
import { citationMessages } from './citations-messages.ts'
import { exportMessages } from './export-messages.ts'
import { marketReportMessages } from './market-report-messages.ts'
import { marketLibraryMessages } from './market-library-messages.ts'
import { domainOverviewMessages } from './domain-overview-messages.ts'
import { domainViewMessages } from './domain-view-messages.ts'
import { rankingMessages } from './ranking-messages.ts'
import { rankingsMessages } from './rankings-messages.ts'
import { areaMessages } from './area-messages.ts'
import { rankCampaignMessages } from './rank-campaign-messages.ts'
import { rankFeatureMessages } from './rank-features-messages.ts'
import { researchMessages } from './research-messages.ts'
import { workspaceMessages } from './workspace-messages.ts'
import { analyticsMessages } from './analytics-messages.ts'
import { searchPerformanceMessages } from './search-performance-messages.ts'
import { visitorVitalsMessages } from './visitor-vitals-messages.ts'
import { helpMessages } from './help-messages.ts'
import { brandCheckMessages } from './brand-check-messages.ts'
import { checksMessages } from './checks-messages.ts'
import { toolsMessages } from './tools-messages.ts'
import { visibilityMessages } from './visibility-messages.ts'
import { visibilityScheduleMessages } from './visibility-schedule-messages.ts'
import { sourceMessages } from './source-messages.ts'
import { behaviorMessages } from './behavior-messages.ts'
import { backlinksMessages } from './backlinks-messages.ts'
import { knowledgeMessages } from './knowledge-messages.ts'
import { reportsMessages } from './reports-messages.ts'
import { contentMessages } from './content-messages.ts'
import { domainsMessages } from './domains-messages.ts'
import { competitorsMessages } from './competitors-messages.ts'
import { googleIndexMessages } from './google-index-messages.ts'
import { indexMonitorMessages } from './index-monitor-messages.ts'
import { googleMessages } from './google-messages.ts'
import { keywordOrderMessages } from './keyword-orders-messages.ts'
import { keywordLibraryMessages } from './keyword-library-messages.ts'
import { keywordResearchMessages } from './keyword-research-messages.ts'
import { keywordDiscoveryMessages } from './keyword-discovery-messages.ts'
import { actionMessages } from './action-messages.ts'
import { agentComputerMessages } from './agent-computer-messages.ts'
import { repositoryMessages } from './repository-messages.ts'
import { companyProfileMessages } from './company-profile-messages.ts'
import { accountMessages } from './account-messages.ts'
import { attentionMessages } from './order-attention-messages.ts'
import { teamMessages } from './team-messages.ts'
import { customerMessages } from './customers-messages.ts'
import { customerInvoiceMessages } from './customer-invoice-messages.ts'
import { fundsMessages } from './funds-messages.ts'
import { paymentMessages } from './payment-messages.ts'
import { billingReportMessages } from './billing-report-messages.ts'
import { overviewMessages } from './overview-messages.ts'
import { overviewAiMessages } from './overview-ai-messages.ts'
import { dashboardMessages } from './dashboard-messages.ts'
import { auditProofMessages } from './audit-proof-messages.ts'
import { auditMessages } from './audit-messages.ts'
import { auditStatisticsMessages } from './audit-statistics-messages.ts'
import { auditAlertMessages } from './audit-alert-messages.ts'
import { auditPerformanceMessages } from './audit-performance-messages.ts'
import { auditCrawlMessages } from './audit-crawl-messages.ts'
import { auditCheckMessages } from './audit-check-messages.ts'
import { auditDeviceMessages } from './audit-device-messages.ts'
import { marketSeriesMessages } from './market-series-messages.ts'
import { firstAuditMessages } from './first-audit-messages.ts'
import { domainInputMessages } from './domain-input-messages.ts'
import { targetMessages } from './target-messages.ts'
import { siteSettingsMessages } from './site-settings-messages.ts'
import { siteTransferMessages } from './site-transfer-messages.ts'
import { organizationMessages } from './organization-messages.ts'
import { activityMessages } from './activity-messages.ts'
import { operatorMessages } from './operator-messages.ts'
import { providerMessages } from './provider-messages.ts'
import { refreshMessages } from './refresh-messages.ts'
import { automationMessages } from './automation-messages.ts'
import { addressMessages } from './address-messages.ts'
import { signupMessages } from './signup-messages.ts'
import { closureMessages } from './closure-messages.ts'
export const messages = {
  ...refreshMessages,
  ...signupMessages,
  ...automationMessages,
  ...operatorMessages,
  ...providerMessages,
  ...organizationMessages,
  ...activityMessages,
  ...overviewMessages,
  ...overviewAiMessages,
  ...dashboardMessages,
  ...auditMessages,
  ...auditStatisticsMessages,
  ...auditAlertMessages,
  ...auditPerformanceMessages,
  ...auditCrawlMessages,
  ...auditCheckMessages,
  ...auditDeviceMessages,
  ...auditProofMessages,
  ...firstAuditMessages,
  ...domainInputMessages,
  ...targetMessages,
  ...siteSettingsMessages,
  ...siteTransferMessages,
  ...teamMessages,
  ...customerMessages,
  ...customerInvoiceMessages,
  ...fundsMessages,
  ...paymentMessages,
  ...billingReportMessages,
  ...accountMessages,
  ...actionMessages,
  ...agentComputerMessages,
  ...repositoryMessages,
  ...companyProfileMessages,
  ...keywordOrderMessages,
  ...keywordLibraryMessages,
  ...keywordResearchMessages,
  ...keywordDiscoveryMessages,
  ...googleMessages,
  ...googleIndexMessages,
  ...indexMonitorMessages,
  ...domainsMessages,
  ...competitorsMessages,
  ...contentMessages,
  ...backlinksMessages,
  ...knowledgeMessages,
  ...reportsMessages,
  ...sourceMessages,
  ...behaviorMessages,
  ...brandCheckMessages,
  ...checksMessages,
  ...toolsMessages,
  ...helpMessages,
  ...visibilityMessages,
  ...visibilityScheduleMessages,
  ...analyticsMessages,
  ...searchPerformanceMessages,
  ...visitorVitalsMessages,
  ...workspaceMessages,
  ...marketMessages,
  ...exportMessages,
  ...citationMessages,
  ...marketReportMessages,
  ...documentRemovalMessages,
  ...marketLibraryMessages,
  ...orderMessages,
  ...purchasePreviewMessages,
  ...placeMessages,
  ...localVolumeMessages,
  ...connectMessages,
  ...attentionMessages,
  ...domainOverviewMessages,
  ...domainViewMessages,
  ...marketSeriesMessages,
  ...rankingMessages,
  ...rankingsMessages,
  ...areaMessages,
  ...rankCampaignMessages,
  ...rankFeatureMessages,
  ...researchMessages,
  ...addressMessages,
  ...closureMessages,
  dashboard: ['Dashboard', 'Dashboard'],
  jobs: ['Aufträge', 'Jobs'],
  allJobs: ['Alle Aufträge', 'All jobs'],
  sites: ['Websites', 'Websites'],
  services: ['Dienste', 'Services'],
  overview: ['Übersicht', 'Overview'],
  audit: ['Site Audit', 'Site audit'],
  audits: ['Prüfläufe', 'Audit history'],
  settings: ['Einstellungen', 'Settings'],
  organization: ['Organisation', 'Organization'],
  orgs: ['Alle Organisationen', 'All organizations'],
  allSites: ['Alle Websites', 'All websites'],
  site: ['Website', 'Website'],
  switcher: ['Organisation und Website wechseln', 'Switch organization and website'],
  searchSites: ['Website suchen', 'Search websites'],
  searchJobs: ['Auftrag oder Website suchen', 'Search jobs or websites'],
  noHits: ['Keine Treffer', 'No matches'],
  clearFilters: ['Filter löschen', 'Clear filters'],
  noSites: ['Keine Website verfügbar', 'No websites available'],
  noAccess: [
    'Bitte die zuständige Person um eine Einladung. Wurde dir der Zugriff gerade entzogen, wähle eine andere Website.',
    'Ask the site owner for an invitation. If you just lost access, select another website.',
  ],
  notAvailable: ['Dieses Ziel ist nicht verfügbar', 'This destination is unavailable'],
  wrongTarget: [
    'Prüfe den Link oder deine Berechtigung. Es wurde keine andere Website geöffnet.',
    'Check your link or your access. No other website was opened.',
  ],
  account: ['Konto', 'Account'],
  notifications: ['Benachrichtigungen', 'Notifications'],
  agents: ['Agenten und Freigaben', 'Agents and approvals'],
  general: ['Allgemein', 'General'],
  crawler: ['Crawler', 'Crawler'],
  access: ['Zugriff', 'Access'],
  operator: ['Betreiber', 'Operator'],
  websiteHint: [
    'Gilt für {domain}. Jeder Abschnitt speichert seine eigenen Einstellungen.',
    'Applies to {domain}. Each section saves its own settings.',
  ],
  websiteName: ['Name der Website', 'Website name'],
  nameHelp: [
    'Der Anzeigename hilft dir, die Website zu erkennen. Die Domain bleibt fest mit ihren Belegen verbunden.',
    'The display name helps you recognise the site. Its domain remains tied to its evidence.',
  ],
  market: ['Markt', 'Market'],
  contentLanguage: ['Sprache der Website', 'Site language'],
  siteDomain: ['Domain', 'Domain'],
  preferencesSaved: ['Einstellungen gespeichert', 'Settings saved'],
  save: ['Speichern', 'Save'],
  unchanged: ['Keine Änderungen', 'No changes'],
  saveConflict: [
    'Eine andere Person oder ein anderer Tab hat die Einstellungen geändert. Lade die aktuellen Werte und prüfe deine Änderung.',
    'These settings changed in another tab or account. Reload the latest values and review your changes.',
  ],
  discardAndLoad: ['Aktuelle Werte laden', 'Load current values'],
  crawlSettingsHelp: [
    'Gilt für jeden neuen Crawl dieser Website. Nachprüfungen behalten ihre ursprünglichen Werte, damit die Ergebnisse vergleichbar sind.',
    'Applies to every new crawl of this website. Rechecks keep their original values so results stay comparable.',
  ],
  perRun: ['Seiten je Crawl', 'Pages per crawl'],
  preferencesDenied: [
    'Du kannst diese Einstellungen einsehen. Änderungen übernimmt die Verwaltung der Website.',
    'You can view these settings. A website manager can change them.',
  ],
  signedInAs: ['Angemeldet als', 'Signed in as'],
  display: ['Darstellung', 'Appearance'],
  readerKeys: ['Agenten und API', 'Agents and API'],
  readerAccess: ['Leseschlüssel', 'Read keys'],
  issueKey: ['Leseschlüssel erstellen', 'Create read key'],
  readerIntro: [
    'Verbinde Agenten und Programme mit dieser Website. Sie lesen nur und geben kein Guthaben aus.',
    'Connect agents and programs to this website. They only read and never spend funds.',
  ],
  revokeKey: ['Widerrufen', 'Revoke'],
  revokeTitle: ['Zugriff widerrufen?', 'Revoke access?'],
  clientName: ['Client-Name', 'Client name'],
  clientTip: [
    'Verwende den exakten Namen, den der Client bei der Verbindung meldet. Erlaubt sind Buchstaben von A bis Z, Ziffern, Punkt, Bindestrich und Unterstrich.',
    'Use the exact name the client sends when connecting. Use A to Z, numbers, dots, hyphens and underscores.',
  ],
  protocol: ['Schnittstelle', 'Interface'],
  readerHelp: [
    'Ein Schlüssel gilt nur für diese Website. Er liest gespeicherte Prüfergebnisse, URLs und Arbeitspakete.',
    'A key covers only this website. It reads stored audit results, URLs and work packages.',
  ],
  readerConfirm: [
    'Erteile nur einem vertrauenswürdigen Client Zugriff. Der Client kann gelesene Daten außerhalb dieser Installation speichern.',
    'Only authorise a client you trust. It may store the information it reads outside this installation.',
  ],
  grantScope: ['Nur Lesen · 0 €', 'Read only · €0'],
  keyLifetime: ['Gültigkeit', 'Validity'],
  untilRevoked: ['Bis zum Widerruf', 'Until revoked'],
  lifetime30: ['30 Tage', '30 days'],
  lifetime90: ['90 Tage', '90 days'],
  lifetime365: ['1 Jahr', '1 year'],
  lastUsed: ['Zuletzt benutzt', 'Last used'],
  neverUsed: ['Noch nicht benutzt', 'Not used yet'],
  readerAuditScope: ['Audits und Arbeitspakete', 'Audits and work packages'],
  readerMarketScope: [
    'Audits, Arbeitspakete und importierte Rankings und Backlinks',
    'Audits, work packages, imported rankings and backlinks',
  ],
  readerIncludeMarket: [
    'Auch importierte Rankings und Backlinks freigeben',
    'Also share imported rankings and backlinks',
  ],
  readerMarketHelp: [
    'Der Client kann die importierten Suchbegriffe, Positionen, Links und Ankertexte aller untersuchten Domains in diesem Arbeitsbereich lesen. Das gilt auch für neue Importe, solange der Schlüssel gilt.',
    'The client can read imported keywords, positions, links and anchor text for every domain analysed in this workspace. This includes new imports while the key is valid.',
  ],
  readerSearch: ['Tageswerte aus der Search Console', 'Daily Search Console totals'],
  readerTraffic: ['Tageswerte zu Besuchern und Aufrufen', 'Daily visitor and page view totals'],
  readerVisibility: [
    'Anzahl der Fragen, Antworten und Antworten mit Website-Zitat',
    'Counts of questions, answers and answers citing this site',
  ],
  readerContent: [
    'Anzahl der Inhaltsprüfungen und geprüften Seiten',
    'Counts of content reviews and pages reviewed',
  ],
  readerMeasurements: [
    'Die Freigabe umfasst gespeicherte Kennzahlen für bis zu 16 Monate, auch wenn sie während der Laufzeit hinzukommen. Suchanfragen, einzelne Besuche, Fragen, Antworten und Seitentexte bleiben privat. Bei einem Wechsel der Datenquelle endet die Freigabe ihrer Tageswerte.',
    'This shares up to 16 months of saved metrics, including updates while the key is active. Search queries, individual visits, questions, answers and page text stay private. Changing the data source ends access to its daily totals.',
  ],
  activeReaders: ['Aktive Schlüssel', 'Active keys'],
  noReaders: [
    'Für diese Website hast du keine aktiven Schlüssel.',
    'You have no active keys for this site.',
  ],
  grantDuplicate: [
    'Für diesen Client wurde bereits ein Schlüssel ausgestellt. Prüfe die aktiven Schlüssel und widerrufe den bisherigen bei Bedarf.',
    'A key has already been issued for this client. Check the active keys and revoke the previous one if needed.',
  ],
  oneTimeKey: ['Dein einmalig sichtbarer Schlüssel', 'Your key is shown once'],
  oneTimeHint: [
    'Kopiere den Schlüssel jetzt in den sicheren Speicher deines Clients. Verwende ihn im Authorization-Header mit dem Präfix Bearer. Teile ihn nicht im Chat.',
    'Copy the key into your client’s secure storage now. Use the Bearer prefix in the Authorization header. Keep the key out of chat.',
  ],
  keyValue: ['Schlüssel', 'Key'],
  copyKey: ['Schlüssel kopieren', 'Copy key'],
  validUntil: ['Gültig bis', 'Valid until'],
  endpoint: ['Zieladresse', 'Endpoint'],
  revokeHelp: [
    'Der Client kann damit keine weiteren Ergebnisse mehr lesen. Bereits abgerufene Kopien bleiben beim Client.',
    'This client will no longer be able to read new results. It keeps any copies already retrieved.',
  ],
  revokedKey: ['Zugriff widerrufen', 'Access revoked'],
  signIn: ['Anmelden', 'Sign in'],
  signOut: ['Abmelden', 'Sign out'],
  email: ['E-Mail-Adresse', 'Email address'],
  password: ['Passwort', 'Password'],
  firstOwner: ['Crawl Foundry einrichten', 'Set up Crawl Foundry'],
  setupCode: ['Einmalcode', 'One-time code'],
  newPassword: ['Passwort (mindestens 12 Zeichen)', 'Password (at least 12 characters)'],
  setupIntro: [
    'Gib den lokalen Einmalcode ein. Er gilt 15 Minuten. Mit diesem Konto verwaltest du die Installation.',
    'Enter your local one-time code. It expires in 15 minutes. This account will manage the installation.',
  ],
  firstSite: ['Erste Website', 'First website'],
  ownSite: ['Eigene Website', 'My website'],
  useSample: ['Mit garten.example starten', 'Start with garten.example'],
  addSite: ['Website hinzufügen', 'Add website'],
  addInfo: [
    'Lege die Website in dieser Organisation an. Den ersten Crawl startest du danach im Site Audit mit „Neuer Crawl“. Es gibt keinen automatischen Abruf.',
    'Add the website to this organization. Then start the first crawl in Site Audit with “New crawl”. Nothing is fetched automatically.',
  ],
  alreadySite: ['Diese Website gibt es schon', 'This website already exists'],
  siteIn: ['{domain} in {organization}', '{domain} in {organization}'],
  siteOpen: ['Öffnen', 'Open'],
  siteCustomer: ['Kunde', 'Client'],
  selectFiles: ['HTML-Export wählen', 'Choose HTML export'],
  singlePage: ['Eine HTML-Datei als Startseite', 'One HTML file as the homepage'],
  exportFolder: ['Ordner mit index.html', 'Folder containing index.html'],
  exportFiles: ['HTML-Dateien', 'HTML files'],
  singleLimit: [
    'Wähle eine öffentliche HTML-Datei in UTF-8 bis 512 KiB. Sie wird als Startseite unter / geprüft.',
    'Choose a public UTF-8 HTML file up to 512 KiB. It will be checked as the homepage at /.',
  ],
  exportLimits: [
    'Wähle einen Ordner mit index.html. Pro Lauf sind bis zu {limit} öffentliche HTML-Seiten möglich. Jede Datei darf höchstens 512 KiB groß sein, zusammen bis zu 4 MiB.',
    'Choose a folder with index.html. Select up to {limit} public HTML pages per run. Each file can be up to 512 KiB, with up to 4 MiB in total.',
  ],
  badExport: [
    'Prüfe den Ordner und die Dateigrößen. Verwende nur öffentliche HTML-Dateien in UTF-8 und einfache Pfadnamen ohne Leerzeichen.',
    'Check the folder and file sizes. Use public UTF-8 HTML files and simple path names without spaces.',
  ],
  exportReady: [
    '{count, plural, one {# Seite ausgewählt} other {# Seiten ausgewählt}} · {size} KiB',
    '{count, plural, one {# page selected} other {# pages selected}} · {size} KiB',
  ],
  exportInfo: [
    'Erst beim Start erhält diese Installation die ausgewählten HTML-Dateien. Sie speichert Befunde und kurze Textauszüge. Skripte und externe Links werden nicht ausgeführt.',
    'The selected HTML files are sent to this installation when you start. Findings and short excerpts are stored. Scripts are never run and external links are never followed.',
  ],
  exportIntro: [
    'Prüfe die Startseite oder einen HTML-Export deiner Website. Eine Datei zeigt den Inhalt zum Zeitpunkt des Exports. HTTP-Status und Erreichbarkeit bleiben offen.',
    'Check your homepage or a static HTML export of your website. Files show content at the time of export. HTTP status and reachability are not measured.',
  ],
  exportAgain: [
    'Wähle den aktualisierten Export mit demselben Seitenpfad. Die Nachprüfung vergleicht den Befund mit deinem gespeicherten Beleg.',
    'Choose the updated export with the same page path. The recheck compares the finding with your saved evidence.',
  ],
  setupExample: [
    'Du beginnst mit garten.example. Eine Prüfung startet erst nach deiner Bestätigung.',
    'You’ll start with garten.example. No audit starts until you confirm it.',
  ],
  setupInvalid: [
    'Der Code ist ungültig oder abgelaufen. Erzeuge im Terminal einen neuen Code.',
    'The code is invalid or expired. Generate a new one in the terminal.',
  ],
  createOwner: ['Inhaberkonto anlegen', 'Create owner account'],
  instance: ['Installation', 'Installation'],
  lastBackup: ['Letzte Sicherung', 'Last backup'],
  lastVerified: ['Letzte erfolgreiche Wiederherstellungsprüfung', 'Last successful recovery test'],
  noBackup: ['Ausstehend', 'Pending'],
  operatorLog: ['Letzte Systemereignisse', 'Recent system events'],
  workerService: ['Auftragsverarbeitung', 'Job processing'],
  browserService: ['Abrufdienst', 'Fetch service'],
  checkService: ['Verbindung prüfen', 'Check connection'],
  readyService: ['Bereit', 'Ready'],
  setup_issued: ['Einmalcode erzeugt', 'Setup code issued'],
  owner_created: ['Inhaberkonto erstellt', 'Owner created'],
  sample_created: ['Beispielwebsite eingerichtet', 'Sample site created'],
  password_reset: ['Passwort zurückgesetzt', 'Password reset'],
  backup_failed: ['Sicherung oder Prüfung fehlgeschlagen', 'Backup or verification failed'],
  backupAction: [
    'Erstelle eine Sicherung und teste die Wiederherstellung mit der lokalen CLI.',
    'Create and verify a backup using the local CLI.',
  ],
  staleBackup: ['Die Sicherung ist älter als ein Tag.', 'This backup is more than a day old.'],
  backup_created: ['Sicherung erstellt', 'Backup created'],
  backup_verified: ['Sicherung geprüft', 'Backup verified'],
  restore_paused: ['Wiederherstellung wartet auf Abgleich', 'Recovery awaiting reconciliation'],
  restore_approved: ['Wiederanlauf freigegeben', 'Recovery approved'],
  module_enabled: ['Modul aktiviert', 'Module enabled'],
  module_disabled: ['Modul deaktiviert', 'Module disabled'],
  grant_created: ['Lesezugriff erteilt', 'Read access granted'],
  grant_revoked: ['Lesezugriff widerrufen', 'Read access revoked'],
  user_created: ['Konto erstellt', 'Account created'],
  update_started: ['Update begonnen', 'Update started'],
  update_finished: ['Update abgeschlossen', 'Update completed'],
  heading: ['Willkommen bei Crawl Foundry', 'Welcome to Crawl Foundry'],
  chooseRole: ['Testzugang wählen', 'Select a sample profile'],
  demo: ['Lokale Demo', 'Local demo'],
  demoIntro: [
    'Prüfe drei Beispielseiten. Die Dateien liegen auf diesem Rechner. Es werden keine Websites aufgerufen.',
    'Audit three sample pages stored on this device. No websites will be contacted.',
  ],
  owner: ['Inhaber · zwei Websites', 'Owner · two websites'],
  editor: ['Bearbeiten · eine Website', 'Editor · one website'],
  reader: ['Lesen · eine Website', 'Reader · one website'],
  openDemo: ['Demo öffnen', 'Open demo'],
  help: ['Hilfe', 'Help'],
  guide: ['Geführter Einstieg', 'Quick tour'],
  report: ['Problem melden', 'Report a problem'],
  copy: ['Vorschau kopieren', 'Copy preview'],
  copied: ['Kopiert', 'Copied'],
  copyFailed: [
    'Bitte markiere den Text und kopiere ihn manuell.',
    'Select the text and copy it manually.',
  ],
  next: ['Weiter', 'Next'],
  // The shared pager below long tables.
  pagerPrevious: ['Vorherige Seite', 'Previous page'],
  pagerNext: ['Nächste Seite', 'Next page'],
  gotIt: ['Verstanden', 'Got it'],
  dark: ['Dunkle Darstellung', 'Dark theme'],
  light: ['Helle Darstellung', 'Light theme'],
  language: ['Sprache wechseln', 'Change language'],
  close: ['Schließen', 'Close'],
  more: ['Mehr', 'More'],
  menu: ['Navigation', 'Navigation'],
  content: ['Zum Inhalt', 'Skip to content'],
  loading: ['Wird geladen …', 'Loading…'],
  retry: ['Erneut versuchen', 'Try again'],
  unavailable: ['Daten konnten nicht geladen werden', 'Could not load data'],
  failed: ['Fehlgeschlagen', 'Failed'],
  loginError: ['Anmeldung fehlgeschlagen. Prüfe deine Angaben.', 'Sign-in failed. Check your details.'],
  networkError: [
    'Der Server antwortet nicht. Du kannst dieselbe Anfrage wiederholen.',
    'The server is not responding. You can retry the same request.',
  ],
  forbidden: ['Dafür fehlt dir die Berechtigung.', 'You do not have permission for this action.'],
  recovery: [
    'Die Installation ist vorübergehend gesperrt. Versuche es später erneut.',
    'This installation is temporarily locked. Try again later.',
  ],
  invalid: ['Bitte prüfe deine Eingaben.', 'Please check your input.'],
  changed: [
    'Deine Berechtigung hat sich geändert. Die Daten werden neu geladen.',
    'Your access changed. Refreshing data.',
  ],
  stale: [
    'Verbindung unterbrochen. Der Zugriff wird erneut geprüft.',
    'Connection interrupted. Checking access again.',
  ],
  offline: ['Verbindung wird wiederhergestellt', 'Reconnecting'],
  conflict: [
    'Die Daten haben sich inzwischen geändert. Lade neu und versuche es noch einmal.',
    'The data changed in the meantime. Reload and try again.',
  ],
  duplicate: [
    'Das gibt es schon. Wähle einen anderen Namen.',
    'This already exists. Choose another name.',
  ],
  limit: [
    'Die Grenze ist erreicht. Entferne Einträge oder erhöhe die Grenze.',
    'The limit is reached. Remove entries or raise the limit.',
  ],
  rateLimited: ['Zu viele Anfragen in kurzer Zeit.', 'Too many requests in a short time.'],
  mailUnavailable: ['Der E-Mail-Versand ist nicht eingerichtet.', 'Sending email is not set up.'],
  spendingLimit: [
    'Du darfst hier nicht genug Guthaben ausgeben. Inhaber oder Admins können das unter Team ändern.',
    'You may not spend enough of this balance. Owners or admins can change that under Team.',
  ],
  quotesOpen: [
    'Zu viele Preisangebote sind noch offen. Sie verfallen nach spätestens 5 Minuten, danach geht es weiter.',
    'Too many price quotes are still open. They expire within 5 minutes at the latest, then you can continue.',
  ],
  serviceStopped: [
    'Der Dienst für den Datenkauf läuft nicht. Es wurde nichts gekauft. Der Betreiber muss ihn auf dem Server starten.',
    'The data purchase service is not running. Nothing was bought. The operator has to start it on the server.',
  ],
  proxy: ['Der Server hat keine gültige Antwort gesendet.', 'The server returned an invalid response.'],
  update: [
    'Eine neue Version ist verfügbar. Lade die Seite neu.',
    'A new version is available. Reload the page.',
  ],
  moduleMissing: [
    'Diese Ansicht konnte nicht geladen werden. Lade die Seite neu.',
    'This view could not be loaded. Reload the page.',
  ],
  reload: ['Neu laden', 'Reload'],
  never: ['Noch nicht geprüft', 'Not checked yet'],
  noData: ['Keine Daten', 'No data'],
  live: ['Live', 'Live'],
  count: [
    '{sites, plural, one {# Website} other {# Websites}} · {orgs, plural, one {# Organisation} other {# Organisationen}}',
    '{sites, plural, one {# website} other {# websites}} · {orgs, plural, one {# organization} other {# organizations}}',
  ],
  siteCount: [
    '{count, plural, one {# Website} other {# Websites}}',
    '{count, plural, one {# website} other {# websites}}',
  ],
  checks: ['Geprüfte Websites', 'Websites checked'],
  current: ['In Arbeit', 'In progress'],
  needsReview: ['Prüfung nötig', 'Needs review'],
  lastCheck: ['Letzte Prüfung', 'Last audit'],
  findings: ['Befunde', 'Findings'],
  pages: ['Geprüfte Seiten', 'Pages checked'],
  warnings: ['Warnungen', 'Warnings'],
  errors: ['Fehler', 'Errors'],
  status: ['Status', 'Status'],
  start: ['Prüfung starten', 'Start audit'],
  startSample: ['Beispiel prüfen', 'Audit sample'],
  again: ['Erneut prüfen', 'Run again'],
  goAudit: ['Zum Site Audit', 'Open site audit'],
  emptyIntro: ['Starte den ersten Prüflauf', 'Start the first audit'],
  emptyText: [
    'Crawl Foundry prüft Titel, Überschriften, Meta-Angaben und Bilder. Das Ergebnis erscheint hier automatisch.',
    'Crawl Foundry checks titles, headings, metadata and images. Results appear here automatically.',
  ],
  emptyJobs: ['Noch keine Aufträge', 'No jobs yet'],
  emptyJobsText: [
    'Sobald du eine Prüfung startest, siehst du hier den Fortschritt.',
    'You’ll see progress here as soon as you start an audit.',
  ],
  readOnly: ['Du hast Lesezugriff.', 'You have read-only access.'],
  full: ['Vollständig', 'Complete'],
  partial: ['Ausschnitt', 'Partial'],
  cost: ['Kostenfrei', 'Free'],
  source: ['Quelle', 'Source'],
  checkedAt: ['Datenstand', 'As of'],
  rendering: ['Rendering', 'Rendering'],
  staticOnly: ['Aus · nur HTML', 'Off · HTML only'],
  duration: ['Geschätzte Dauer', 'Estimated time'],
  sampleDuration: ['Einige Sekunden', 'A few seconds'],
  pageLimit: ['Seitenlimit', 'Page limit'],
  resultId: ['Ergebnis-ID', 'Result ID'],
  revision: ['Revision', 'Revision'],
  operationId: ['Auftrags-ID', 'Job ID'],
  started: ['Gestartet', 'Started'],
  scope: ['Umfang', 'Coverage'],
  run: ['Prüflauf', 'Audit run'],
  openRun: ['Lauf öffnen', 'View run'],
  job: ['Auftrag', 'Job'],
  back: ['Zurück', 'Back'],
  backJobs: ['Zurück zu den Aufträgen', 'Back to jobs'],
  backHistory: ['Zurück zu den Prüfläufen', 'Back to audit history'],
  completed: ['Erledigt', 'Completed'],
  cancelled: ['Abgebrochen', 'Cancelled'],
  cancelAudit: ['Prüfung abbrechen', 'Cancel audit'],
  keepAudit: ['Weiterlaufen lassen', 'Keep running'],
  cancelAuditQuestion: ['Diese Prüfung abbrechen?', 'Cancel this audit?'],
  cancelAuditImpact: [
    'Frühere Ergebnisse bleiben erhalten. Für diesen Lauf gibt es kein neues Ergebnis. Bereits gestartete HTTP-Prüfungen zählen weiter zum Tageslimit.',
    'Earlier results stay available. This run will produce no new result. HTTP audits already sent still count towards the daily limit.',
  ],
  cancellingAudit: ['Abbruch angefordert', 'Cancellation requested'],
  cancelAuditPending: [
    'Der laufende Schritt wird beendet. Danach kannst du eine neue Prüfung starten.',
    'The current step is stopping. Once it stops you can start a new audit.',
  ],
  cancelAuditReconcile: [
    'Der Abbruch ist vorgemerkt. Wir klären noch die bereits gesendete Anfrage. Bis dahin bleibt der Betrag reserviert.',
    'Cancellation was requested. The amount stays reserved while we check the request already sent.',
  ],
  auditCancelled: [
    'Auf Wunsch abgebrochen. Frühere Ergebnisse bleiben erhalten. Eine neue Prüfung erfordert eine neue Bestätigung.',
    'Cancelled on request. Earlier results are still available. A new audit requires fresh confirmation.',
  ],
  blocked: ['Blockiert', 'Blocked'],
  running: ['Läuft', 'Running'],
  queued: ['Wartet', 'Queued'],
  unresolved: ['Ungeklärt beendet', 'Closed without confirmation'],
  acceptance_unknown: ['Abgleich läuft', 'Reconciling'],
  allStates: ['Alle Status', 'All statuses'],
  firstStep: ['Website auswählen', 'Choose a website'],
  results: ['Ergebnis', 'Result'],
  worker: [
    'Der Worker prüft die Seiten. Du kannst diese Ansicht verlassen und den Lauf später unter Aufträge öffnen.',
    'The worker is checking the pages. You can leave this view and return to the run under Jobs.',
  ],
  nextReview: [
    'Bearbeite zuerst die Fehler. Halte den Ausgangszustand in einem Arbeitspaket fest.',
    'Review the affected pages. Start with errors, then look at the warnings.',
  ],
  noIssues: [
    'Keine Befunde in den geprüften Seiten. Prüfe nach der nächsten Änderung erneut.',
    'No findings on the checked pages. Run another audit after the next change.',
  ],
  reconcile: [
    'Die Bestätigung fehlt. Es wird kein zweiter Auftrag gesendet.',
    'Confirmation is missing. No duplicate job will be sent.',
  ],
  accessChanged: [
    'Die Berechtigung oder Zuordnung hat sich geändert. Prüfe den Zugriff auf diese Website.',
    'Access or assignment changed. Check permissions for this website.',
  ],
  timeOut: [
    'Die Wartezeit ist abgelaufen. Bitte den Betreiber um einen Abgleich.',
    'The job timed out. Ask the operator to reconcile it.',
  ],
  failedCheck: ['Die Prüfung konnte nicht abgeschlossen werden.', 'The audit could not be completed.'],
  siteHelp: [
    'Ein Auftrag prüft die ausgewählte Website. Filter im Dashboard ändern diese Auswahl nicht.',
    'Each job checks the selected website. Dashboard filters do not change this selection.',
  ],
  exportSource: ['Eigener HTML-Export', 'Your HTML export'],
  notMeasured: ['Nicht gemessen', 'Not measured'],
  sampleSource: ['Lokale HTML-Beispiele', 'Local HTML samples'],
  seeResult: ['Ergebnis öffnen', 'View result'],
  selectOrg: ['Organisation filtern', 'Filter organizations'],
  filterSite: ['Website filtern', 'Filter websites'],
  service: ['Dienst', 'Service'],
  rows: [
    '{count, plural, one {# Auftrag} other {# Aufträge}}',
    '{count, plural, one {# job} other {# jobs}}',
  ],
  currentSelection: ['Aktive Auswahl', 'Current selection'],
  signingIn: ['Anmeldung läuft …', 'Signing in…'],
  showNavigation: ['Navigation einblenden', 'Show navigation'],
  hideNavigation: ['Navigation ausblenden', 'Hide navigation'],
  confirmTitle: ['Prüfung bestätigen', 'Confirm audit'],
  cancel: ['Abbrechen', 'Cancel'],
  target: ['Ziel', 'Target'],
  payer: ['Zahler', 'Payer'],
  amount: ['Preis', 'Price'],
  route: ['Bereich', 'Section'],
  priceInfo: [
    'Die Prüfung nutzt nur lokale Beispieldateien und kostet nichts.',
    'This audit uses only local sample files and is free.',
  ],
  title_missing: ['Seitentitel fehlt', 'Missing page title'],
  fix_title_missing: [
    'Gib der Seite im HTML-Kopf einen kurzen Titel, der ihr Thema nennt. Er erscheint auch im Browsertab.',
    'Add a short, descriptive title in the page head. It also labels the browser tab.',
  ],
  title_multiple: ['Mehrere Seitentitel', 'Multiple page titles'],
  fix_title_multiple: [
    'Behalte in der Vorlage genau einen aussagekräftigen Seitentitel.',
    'Keep one descriptive page title in the template.',
  ],
  heading_missing: ['Hauptüberschrift fehlt', 'Missing main heading'],
  fix_heading_missing: [
    'Setze eine sichtbare H1 über den Hauptinhalt, die das Thema der Seite nennt.',
    'Add a visible H1 above the main content that describes the page.',
  ],
  heading_multiple: ['Mehrere Hauptüberschriften', 'Multiple main headings'],
  fix_heading_multiple: [
    'Prüfe die Gliederung. Markiere den Seitentitel als H1 und ordne Unterthemen darunter ein.',
    'Review the structure. Use an H1 for the page heading and nest subheadings below it.',
  ],
  description_missing: ['Meta-Beschreibung fehlt', 'Missing meta description'],
  fix_description_missing: [
    'Fasse den Seiteninhalt im Meta-Tag „description“ knapp zusammen. Suchmaschinen können den Text im Suchergebnis verwenden.',
    'Add a concise summary to the description meta tag. Search engines may use it in search results.',
  ],
  description_multiple: ['Mehrere Meta-Beschreibungen', 'Multiple meta descriptions'],
  fix_description_multiple: [
    'Entferne doppelte Beschreibungen aus der Vorlage und behalte eine passende Zusammenfassung.',
    'Remove duplicate descriptions from the template and keep one relevant summary.',
  ],
  language_missing: ['Seitensprache fehlt', 'Missing page language'],
  fix_language_missing: [
    'Gib die Sprache am html-Element an, etwa lang="de". So können Screenreader die richtige Aussprache wählen.',
    'Set the lang attribute on the html element, for example lang="en", so screen readers can choose a pronunciation.',
  ],
  alt_missing: ['Bild ohne Alt-Attribut', 'Missing image alt attribute'],
  fix_alt_missing: [
    'Beschreibe aussagekräftige Bilder im Alt-Attribut. Bei rein dekorativen Bildern bleibt das Attribut leer.',
    'Describe meaningful images in the alt attribute. Use an empty alt attribute for decorative images.',
  ],
  noindex: ['Indexierung ausgeschlossen', 'Indexing disabled'],
  fix_noindex: [
    'Prüfe, ob die Seite in Suchergebnissen erscheinen soll. Entferne „noindex“ nur dann.',
    'Check whether this page should appear in search results before removing noindex.',
  ],
  canonical_multiple: ['Mehrere kanonische URLs', 'Multiple canonical URLs'],
  fix_canonical_multiple: [
    'Bestimme die bevorzugte URL der Seite und behalte im HTML nur den passenden Canonical-Verweis.',
    'Choose the preferred URL for this page. Keep only the corresponding canonical link in the HTML.',
  ],
  http_error: ['Seite nicht erreichbar', 'Page returned an error'],
  fix_http_error: [
    'Prüfe das Ziel und seinen Verweis. Stelle den Inhalt unter der verlinkten URL wieder bereit oder korrigiere den Link.',
    'Check the destination and its referring link. Restore the page at the linked address or update the link.',
  ],
  workPackages: ['Arbeitspakete', 'Work packages'],
  createTask: ['Arbeitspaket anlegen', 'Create work package'],
  taskHint: [
    'Wähle im Site Audit einen Befund aus. Das Arbeitspaket hält fest, was die Prüfung gefunden hat.',
    'Select a finding in the site audit to keep a record of what the check found.',
  ],
  before: ['Vorher', 'Before'],
  after: ['Nachprüfung', 'Recheck'],
  open: ['Offen', 'Open'],
  declined: ['Abgelehnt', 'Declined'],
  waiting: ['Nachprüfung steht aus', 'Awaiting recheck'],
  fixed: ['Behoben', 'Fixed'],
  still_present: ['Weiterhin auffällig', 'Still present'],
  not_checked: ['Nicht geprüft', 'Not checked'],
  not_comparable: ['Nicht vergleichbar', 'Not comparable'],
  expired: ['Detail abgelaufen', 'Details expired'],
  expiredInfo: [
    'Die Detaildaten dieses Laufs sind abgelaufen. Gespeicherte Belege findest du in den Arbeitspaketen, solange sie aufbewahrt werden.',
    'Details for this run have expired. Saved evidence stays available in work packages until it expires.',
  ],
  openInfo: [
    'Ändere die Seite und bestätige anschließend die Umsetzung. Erst die Nachprüfung zeigt, ob die Änderung wirkt.',
    'Edit the page and confirm your change. The recheck will show whether it worked.',
  ],
  waitingInfo: [
    'Die Änderung ist als umgesetzt markiert. Prüfe jetzt dieselbe Seite mit denselben Einstellungen.',
    'The change is marked as applied. Check the same page again with the original settings.',
  ],
  declinedInfo: [
    'Die Änderung wurde abgelehnt. Der ursprüngliche Befund bleibt dokumentiert.',
    'The change was declined. The original observation remains available.',
  ],
  fixedInfo: [
    'Die neue Prüfung bestätigt die Änderung für diesen Befund.',
    'The recheck confirms the change for this finding.',
  ],
  stillInfo: [
    'Die geprüfte Seite erfüllt das Kriterium noch nicht. Prüfe die Änderung im ausgelieferten HTML.',
    'The page still fails the check. Review the change in the served HTML.',
  ],
  uncheckedInfo: [
    'Die Nachprüfung konnte diese URL nicht auswerten. Prüfe ihre Erreichbarkeit und Verlinkung.',
    'The recheck could not evaluate this URL. Check its availability and incoming links.',
  ],
  compareInfo: [
    'Prüfumfang, Regel, Link oder URL-Zuordnung weichen ab. Ein Erfolg lässt sich daraus nicht ableiten.',
    'Coverage, rule, link or URL identity changed. The results cannot confirm a fix.',
  ],
  taskExpired: [
    'Die Aufbewahrungsfrist ist abgelaufen. Starte für eine neue Ausgangslage einen Site Audit.',
    'The retention period has ended. Run a site audit to establish a new baseline.',
  ],
  recheck: ['Nachprüfung starten', 'Start recheck'],
  manual: ['Manuell umgesetzt', 'Mark as applied'],
  decline: ['Ablehnen', 'Decline'],
  declineTitle: ['Änderung ablehnen?', 'Decline this change?'],
  declineExplain: [
    'Das Paket wird geschlossen. Der Befund bleibt bis zum Ablauf des Belegs sichtbar.',
    'The package will close. The finding remains visible until its evidence expires.',
  ],
  verifyLink: [
    'Prüfe dieselbe Quellseite erneut. Ein neues Ziel muss mit HTTP 200 antworten. Der Linktext muss an derselben Stelle eindeutig bleiben.',
    'Recheck the same source page. A new destination must return HTTP 200. Keep the link text unique in the same section.',
  ],
  verifyChange: [
    'Starte im Arbeitspaket eine Nachprüfung. Prüfe, ob die Seite mit HTTP 200 antwortet und der Befund behoben ist.',
    'Run a new check from this work package. Verify that the page returns HTTP 200 and the issue is resolved.',
  ],
  copyInstruction: ['Anleitung kopieren', 'Copy instructions'],
  copyUnavailable: [
    'Markiere die Anleitung und kopiere sie von Hand.',
    'Select the instructions and copy them manually.',
  ],
  editExample: ['Beispiel bearbeiten', 'Edit sample'],
  editExampleText: [
    'Diese Änderung betrifft nur die lokalen HTML-Beispieldaten dieser Website.',
    'This edit only affects this website’s local sample HTML.',
  ],
  newTitle: ['Neuer Seitentitel', 'New page title'],
  newDescription: ['Neue Meta-Beschreibung', 'New meta description'],
  saveExample: ['Beispiel speichern', 'Save sample'],
  savedExample: [
    'Beispiel gespeichert. Bestätige jetzt die Umsetzung.',
    'Sample saved. Confirm the change when you are ready.',
  ],
  savedAgain: [
    'Beispiel gespeichert. Starte jetzt die Nachprüfung.',
    'Sample saved. Start another recheck.',
  ],
  proofId: ['Beleg-ID', 'Evidence ID'],
  packageId: ['Paket-ID', 'Package ID'],
  techData: ['Details zum Beleg', 'Evidence details'],
  expiresAt: ['Aufbewahrung bis', 'Retained until'],
  versions: ['Regel / URL-Version', 'Rule / URL version'],
  selectRule: ['Prüfregel auswählen', 'Choose a rule'],
  allRules: ['Alle Regeln', 'All rules'],
  auditPages: ['Seiten', 'Pages'],
  firstPage: ['Erste Seite', 'First page'],
  allFindings: ['Alle Befunde', 'All findings'],
  urlList: ['URLs', 'URLs'],
  pageDetails: ['URL-Details', 'URL details'],
  inspectPage: ['Beleg ansehen', 'View evidence'],
  openPackage: ['Arbeitspaket öffnen', 'Open work package'],
  backUrls: ['Zurück zur URL-Liste', 'Back to URLs'],
  allPages: ['Alle Seiten', 'All pages'],
  withFindings: ['Mit Befunden', 'With findings'],
  failedPages: ['HTTP-Fehler', 'HTTP errors'],
  cleanPages: ['Ohne Befund', 'No findings'],
  pageSelection: ['Seitenauswahl', 'Page filter'],
  pagePosition: ['Seite {page} von {pages} · {total} URLs', 'Page {page} of {pages} · {total} URLs'],
  pagePath: ['Seite', 'Page'],
  incoming: ['Eingehende Links', 'Incoming links'],
  outgoing: ['Ausgehende Links', 'Outgoing links'],
  statusHttp: ['HTTP-Status', 'HTTP status'],
  linkedFrom: ['Verlinkt von', 'Linked from'],
  requestedPath: ['Ursprünglicher Link', 'Original link'],
  place_navigation: ['Navigation', 'Navigation'],
  place_content: ['Inhalt', 'Content'],
  place_footer: ['Fußzeile', 'Footer'],
  observedTitles: ['Seitentitel', 'Page titles'],
  observedHeadings: ['H1-Überschriften', 'H1 headings'],
  observedDescriptions: ['Meta-Beschreibungen', 'Meta descriptions'],
  observedAlt: ['Bilder ohne Alt-Attribut', 'Images missing alt attributes'],
  observedCanonicals: ['Canonical-Verweise', 'Canonical links'],
  observedLang: ['Sprache gesetzt', 'Language specified'],
  observedNoindex: ['Noindex gesetzt', 'Noindex present'],
  yes: ['Ja', 'Yes'],
  no: ['Nein', 'No'],
  issueError: ['Fehler', 'Error'],
  issueWarning: ['Warnung', 'Warning'],
  detailsIntro: ['Dein nächster Schritt', 'Next step'],
  retainNote: [
    'Ein Arbeitspaket speichert diesen Befund mit URL und kurzem Beleg für bis zu 13 Monate.',
    'A work package saves this finding with the URL and a short excerpt for up to 13 months.',
  ],
  auditSite: ['Website prüfen', 'Audit website'],
  httpDuration: ['Bis zu 4 Minuten', 'Up to 4 minutes'],
  crawlProgress: ['{checked} von {planned} Seiten geprüft', '{checked} of {planned} pages checked'],
  renderedSource: ['HTTPS mit JavaScript', 'HTTPS with JavaScript'],
  renderFallbackSource: [
    'HTTPS · Nur HTML nach Renderfehler',
    'HTTPS · HTML only after rendering failed',
  ],
  httpSource: ['HTML im isolierten Netzwerk', 'HTML on the isolated network'],
  httpsSource: ['Isoliertes HTTPS-Labor', 'Isolated HTTPS lab'],
  httpInfo: [
    'Die Prüfung liest nur HTML von der freigegebenen Website im isolierten Netzwerk. Sie kostet nichts.',
    'The audit only reads HTML from the approved site on the isolated network. It is free.',
  ],
  fetch_denied: [
    'Die Zieladresse ist nicht freigegeben. Bitte den Betreiber, die Netzwerkzuordnung zu prüfen.',
    'This address is blocked. Ask the operator to check the network configuration.',
  ],
  dns_failed: [
    'Das DNS der Website liefert keine öffentliche IPv4-Adresse. Prüfe den A-Eintrag der Domain.',
    'The website DNS returns no public IPv4 address. Check the A record of the domain.',
  ],
  redirect_foreign: [
    'Die Startseite leitet auf eine andere Domain weiter. Trage diese Domain als Website ein.',
    'The home page redirects to another domain. Enter that domain as the website.',
  ],
  robots: [
    'Die robots.txt schließt die Startseite vom Abruf aus. Prüfe die Freigabe.',
    'The robots.txt policy excludes the home page. Review the site policy.',
  ],
  unreachable: [
    'Die Website oder der Abrufdienst antwortet nicht. Prüfe die Verbindung.',
    'The website or fetch service is unavailable. Check the connection.',
  ],
  oversize: [
    'Die Seite überschreitet das Limit von 2 MiB oder 50.000 HTML-Knoten.',
    'The page exceeded 2 MiB or 50,000 HTML nodes.',
  ],
  unsupported: [
    'Der Abruf hat kein unterstütztes HTML geliefert. Prüfe den Inhaltstyp.',
    'The site returned an unsupported response. Check its content type.',
  ],
  busy: [
    'Der Abrufdienst ist ausgelastet. Versuche es später erneut.',
    'The fetch service is busy. Try again later.',
  ],
  singlePackage: ['Arbeitspaket', 'Work package'],
  historyIssue: ['Ursprünglicher Befund', 'Original finding'],
  updatedTitle: ['Die Seite hat jetzt einen Seitentitel.', 'The page now has a title.'],
  updatedDescription: [
    'Die Seite hat jetzt eine Meta-Beschreibung.',
    'The page now has a meta description.',
  ],
  httpShort: ['HTTP', 'HTTP'],
  partialNote: [
    'Die Prüfung konnte nur einen Teil der Seiten erfassen. Prüfe, ob die gesuchte URL dabei war.',
    'The audit covered only part of the site. Check whether it included the URL you need.',
  ],
  site_created: ['Eigene Website eingerichtet', 'Website connected'],
  https_approved: ['HTTPS-Prüfung im Labor freigegeben', 'HTTPS lab audit approved'],
  https_revoked: ['HTTPS-Laborfreigabe widerrufen', 'HTTPS lab approval revoked'],
  public_https_approved: ['Öffentliche HTTPS-Prüfung freigegeben', 'Public HTTPS audit approved'],
  public_https_revoked: [
    'Freigabe für öffentliche HTTPS-Prüfung widerrufen',
    'Public HTTPS approval revoked',
  ],
  package_erased: ['Arbeitspaket und Belege gelöscht', 'Work package and evidence erased'],
  organizationId: ['Organisations-ID', 'Organization ID'],
  workspaceId: ['Workspace-ID', 'Workspace ID'],
  unsavedSample: [
    'Speichere die Änderung oder leere das Feld, bevor du fortfährst.',
    'Save the change or clear the field before continuing.',
  ],
  httpNotReady: [
    'Der lokale HTML-Export ist nicht verbunden. Bitte den Betreiber, ihn mit dem Befehl „site“ einzubinden.',
    'The local HTML export is offline. Ask the operator to reconnect it with the site command.',
  ],
  interrupted: [
    'Die Prüfung wurde unterbrochen. Starte sie erneut, wenn der Abrufdienst bereit ist.',
    'The audit was interrupted. Start a new check when the fetch service is ready.',
  ],
  oauthTitle: ['MCP-Verbindung autorisieren', 'Authorize MCP connection'],
  oauthApprove: ['Verbindung erlauben', 'Approve connection'],
  oauthDeny: ['Ablehnen', 'Deny'],
  oauthRedirectTo: ['Rücksprungziel', 'Redirect URI'],
  oauthInvalidRequest: [
    'Die Autorisierungsanfrage ist ungültig oder abgelaufen.',
    'The authorization request is invalid or expired.',
  ],
  oauthNoSites: [
    'Für diese Verbindung steht keine Website mit Eigentümerrechten zur Verfügung.',
    'No website with owner access is available for this connection.',
  ],
  mcpOAuthEndpoint: ['MCP-Serveradresse (OAuth 2.1)', 'MCP server endpoint (OAuth 2.1)'],
  copyEndpoint: ['Adresse kopieren', 'Copy endpoint'],
  oauthBack: ['Zurück zur Übersicht', 'Back to dashboard'],
} as const
export type Label = keyof typeof messages
export type Translate = (key: Label, args?: Record<string, string | number>) => string
const pick = (side: 0 | 1) =>
  Object.fromEntries(Object.entries(messages).map(([key, pair]) => [key, pair[side]])) as Texts
const loaded: Partial<Record<Locale, Texts>> = {}
export const texts = (locale: Locale) => (loaded[locale] ??= pick(locale === 'de' ? 0 : 1))
export const translator = (locale: Locale, linked = false) => translate(texts(locale), locale, linked)
