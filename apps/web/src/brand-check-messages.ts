export const brandCheckMessages = {
  bcTitle: ['Markencheck', 'Brand check'],
  bcOwn: ['Aus deinen KI-Antworten', 'From your AI answers'],
  bcLocal: [
    'Kostenlos und ohne neue KI-Abfrage. Es zählen die Antworten, die auf deiner Website gespeichert sind.',
    'Free and without a new AI request. It counts the answers saved for your website.',
  ],
  bcBrand: ['Marke', 'Brand'],
  bcModelMentions: ['Nennungen je Modell', 'Mentions by model'],
  bcSaved: ['Gespeicherte Antworten prüfen', 'Check saved answers'],
  bcChoose: ['Website auswählen', 'Select a site'],
  bcNone: ['Keine passenden Antworten', 'No matching answers'],
  bcMissing: [
    'Für diese Marke liegen auf der gewählten Website noch keine Antworten vor.',
    'The selected site has no recorded answers for this brand yet.',
  ],
  bcDraft: ['Prompt entwerfen', 'Draft a prompt'],
  bcEvidence: ['Zu den Antworten', 'View answers'],
  bcBasis: [
    'Je Prompt und Modell zählt die neueste Antwort zur exakt passenden Marke.',
    'The latest answer for each prompt and model with the exact brand name counts.',
  ],
  bcRatio: ['{shown, number} von {total, number}', '{shown, number} of {total, number}'],
  bcExisting: ['Zu den Prompts der Website', 'View site prompts'],
  bcExcerpt: [
    'Im gezeigten Ausschnitt gibt es keine Antwort für diese Marke.',
    'The displayed selection contains no answer for this brand.',
  ],
} satisfies Record<string, readonly [string, string]>
