export const brandCheckMessages = {
  bcTitle: ['Markencheck', 'Brand check'],
  bcPickSite: ['Website für den KI-Checker auswählen', 'Select a website for the AI checker'],
  bcBrand: ['Marke', 'Brand'],
  bcSites: ['Marken deiner Websites', 'Brands of your websites'],
  bcIntro: ['Welche KI-Modelle erwähnen die Marke?', 'Which AI models mention the brand?'],
  bcModelMentions: ['Nennungen je Modell', 'Mentions by model'],
  bcSaved: ['Gespeicherte Antworten prüfen', 'Check saved answers'],
  bcChoose: ['Website auswählen', 'Select a site'],
  bcSource: ['Datenquelle', 'Data source'],
  bcCheck: ['Marke prüfen', 'Check brand'],
  bcDifferent: [
    'Geprüft wird mit den gespeicherten KI-Antworten einer Website.',
    'The check uses the stored AI answers of one website.',
  ],
  bcNone: ['Keine passenden Antworten', 'No matching answers'],
  bcMissing: [
    'Für diese Marke liegen auf der gewählten Website noch keine Antworten vor.',
    'The selected site has no recorded answers for this brand yet.',
  ],
  bcNoSite: [
    'Für die Prüfung eigener Daten brauchst du eine Website mit KI-Sichtbarkeit.',
    'To check your own data, you need a site with AI visibility.',
  ],
  bcDraft: ['Prompt entwerfen', 'Draft a prompt'],
  bcEvidence: ['Zu den Antworten', 'View answers'],
  bcBasis: [
    'Je Prompt und Modell zählt die neueste Antwort zur exakt passenden Marke.',
    'The latest answer for each prompt and model with the exact brand name counts.',
  ],
  bcLocal: ['Nur gespeicherte Antworten · Keine KI-Abfrage', 'Stored answers only · No AI request'],
  bcRatio: ['{shown, number} von {total, number}', '{shown, number} of {total, number}'],
  bcBack: ['Zur Übersicht', 'Back to overview'],
  bcSelectHint: [
    'Wähle eine Website und prüfe die dort gespeicherten Antworten.',
    'Choose a site and check the answers saved there.',
  ],
  bcExisting: ['Zu den Prompts der Website', 'View site prompts'],
  bcReset: ['Weitere Marke prüfen', 'Check another brand'],
  bcExcerpt: [
    'Im gezeigten Ausschnitt gibt es keine Antwort für diese Marke.',
    'The displayed selection contains no answer for this brand.',
  ],
  bcInvalid: [
    'Gib einen Markennamen mit bis zu 120 Zeichen ein.',
    'Enter a brand name up to 120 characters.',
  ],
} as const
