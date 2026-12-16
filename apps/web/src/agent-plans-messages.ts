export const agentPlanMessages = {
  apRules: [
    'Die Agenten schlagen anhand der gespeicherten Belege den nächsten Schritt vor. Du änderst die Website selbst und gibst jede Nachprüfung einzeln frei.',
    'Agents use saved evidence to suggest the next step. You make the changes on your site and approve each recheck separately.',
  ],
  apSearch: ['Suchanalyse-Agent', 'Search analysis agent'],
  apAuditRole: [
    'Vergleicht denselben Befund mit einem neuen Site Audit.',
    'Compares the original finding with a new site audit.',
  ],
  apSearchRole: [
    'Vergleicht gespeicherte Suchwerte für dieselbe Zielseite und Suchanfrage.',
    'Compares saved search measurements for the same landing page and query.',
  ],
  apSource: ['Gespeicherte Messwerte', 'Saved measurements'],
  apFee: ['Je Nachprüfung', 'Per recheck'],
  apUnassigned: ['Nicht zugewiesen', 'Unassigned'],
  apReview: [
    'Prüfe den Vorschlag und entscheide, wer ihn umsetzt.',
    'Review the suggestion and decide who will make the change.',
  ],
  apApproval: [
    'Die Website-Verwaltung muss die Umsetzung freigeben.',
    'A site manager needs to approve this change.',
  ],
  apManual: [
    'Setze die freigegebene Änderung um und bestätige sie im Arbeitspaket.',
    'Make the approved change and confirm it in the work package.',
  ],
  apAssigned: [
    'Die zuständige Person bestätigt die Änderung nach der Umsetzung.',
    'The assignee will confirm the change once it is in place.',
  ],
  apTrack: ['Verfolge die Nachprüfung im laufenden Auftrag.', 'Follow the recheck in the current job.'],
  apUnclear: [
    'Der Ausgang des letzten Auftrags ist unklar. Prüfe den Lauf, bevor du fortfährst.',
    'The last job has no confirmed outcome. Check the run before continuing.',
  ],
  apRetry: [
    'Prüfe den letzten Lauf. Ein neuer Versuch braucht eine eigene Freigabe.',
    'Review the last run. A new attempt needs separate approval.',
  ],
  apMeasure: [
    'Gib den Vergleich mit einem späteren, gleich langen Zeitraum frei.',
    'Approve a comparison with a later period of the same length.',
  ],
  apRecheck: [
    'Gib die Nachprüfung frei, um die Änderung zu überprüfen.',
    'Approve a recheck to verify the change.',
  ],
  apResult: [
    'Vergleiche den ursprünglichen Befund mit der bestätigten Korrektur.',
    'Compare the original finding with the verified fix.',
  ],
  apSearchResult: [
    'Vergleiche die Suchwerte vor und nach der Änderung. Die Ursache bleibt offen.',
    'Compare search performance before and after the change. The cause remains unknown.',
  ],
  apOnce: ['Einmalig freigeben', 'Approve once'],
  apOneCheck: [
    'Diese Freigabe gilt für eine Nachprüfung. Crawl Foundry ändert keine Inhalte auf deiner Website.',
    'This approval covers one recheck. Crawl Foundry will not edit your website.',
  ],
  apOneMeasurement: [
    'Crawl Foundry vergleicht einmalig die gespeicherten Werte und legt den neuen Beleg im Arbeitspaket ab. Es werden keine neuen Daten bei Google abgerufen.',
    'Crawl Foundry compares the saved measurements once and adds the new evidence to the work package. No new data is requested from Google.',
  ],
  apCompare: ['Zum letzten Paketvergleich', 'View latest package comparison'],
  apDraft: ['Nachprüfung im Bericht öffnen', 'Open recheck in a report'],
  apDraftScope: [
    'Dieser Entwurf enthält die Ergebnisse eines Arbeitspakets. Die Belege bleiben im Action Center.',
    'This draft covers one work package. The evidence stays in the Action Center.',
  ],
  apReportMissing: [
    'Für dieses Arbeitspaket liegt im gewählten Zeitraum keine vergleichbare Nachprüfung vor.',
    'This work package has no comparable recheck in the selected period.',
  ],
} as const
