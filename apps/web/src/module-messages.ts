// The modules of an organization: what each one is for and what rests without it.
export const moduleMessages = {
  moFind: ['Recherche', 'Research'],
  moFindText: ['Finden, was sich lohnt.', 'Find what is worth it.'],
  moMeasure: ['Messen', 'Measure'],
  moMeasureText: ['Sehen, was sich verändert.', 'See what changes.'],
  moWork: ['Arbeiten', 'Work'],
  moWorkText: ['Umsetzen und zeigen.', 'Get it done and show it.'],
  moCount: ['{on} von {all} an', '{on} of {all} on'],
  moRests: ['Ruht.', 'Off.'],
  moKeeps: ['Alle Daten bleiben.', 'All data stays.'],
  moScope: ['Gilt sofort für alle Websites.', 'Applies to all websites at once.'],
  moOn: ['{name} ist an.', '{name} is on.'],
  moOff: ['{name} ist aus. {rest}', '{name} is off. {rest}'],
  moUnsaved: ['Nicht gespeichert.', 'Not saved.'],
  moAgain: ['Nochmal', 'Try again'],
  moLockedTip: [
    'Nur der Betreiber dieser Installation schaltet es wieder ein.',
    'Only the operator of this installation can turn it on again.',
  ],
  moLockedOwn: ['Für alle einschalten', 'Turn on for everyone'],

  moKeywords: [
    'Begriffe finden und sehen, wo du bei Google stehst.',
    'Find terms and see where you rank on Google.',
  ],
  moKeywordsOff: [
    'Rankings werden nicht gemessen, Listen sind nicht erreichbar.',
    'Rankings are not measured and lists are out of reach.',
  ],
  moCompetition: [
    'Sehen, wofür andere gefunden werden und du nicht.',
    'See what others are found for and you are not.',
  ],
  moCompetitionOff: [
    'Vergleiche mit Wettbewerbern sind nicht erreichbar.',
    'Comparisons with competitors are out of reach.',
  ],
  moBacklinks: [
    'Wer auf dich verlinkt und welche Links verloren gehen.',
    'Who links to you and which links get lost.',
  ],
  moBacklinksOff: [
    'Neue und verlorene Links werden nicht geprüft.',
    'New and lost links are not checked.',
  ],
  moVisibility: [
    'Ob ChatGPT, Gemini und andere dich nennen.',
    'Whether ChatGPT, Gemini and others mention you.',
  ],
  moVisibilityOff: ['KI-Antworten werden nicht geprüft.', 'AI answers are not checked.'],
  moMonitoring: ['Wer kommt, woher und was die Leute tun.', 'Who visits, from where and what they do.'],
  moMonitoringOff: [
    'Die Messung pausiert. Bei Connect gilt die Pause, sobald sie dort ankommt. Entferne das Skript, wenn die Messung sofort stoppen muss.',
    'Measurement is paused. Connect applies the pause when it receives it. Remove the script if measurement must stop immediately.',
  ],
  moGoogle: [
    'Klicks und Suchbegriffe direkt aus Google.',
    'Clicks and search terms straight from Google.',
  ],
  moGoogleOff: [
    'Google wird nicht abgefragt. Die Lücke lässt sich später füllen.',
    'Google is not queried. The gap can be filled later.',
  ],
  moContent: ['Texte planen, schreiben und verbessern.', 'Plan, write and improve texts.'],
  moContentOff: ['Entwürfe und Pläne sind nicht erreichbar.', 'Drafts and plans are out of reach.'],
  moAgents: ['Agenten erledigen Aufgaben, du gibst frei.', 'Agents do tasks, you approve.'],
  moAgentsOff: [
    'Es starten keine neuen Aufgaben, offene Freigaben warten.',
    'No new tasks start and open approvals wait.',
  ],
  moReports: [
    'Fertige Berichte für Kunden, auch nach Plan.',
    'Finished client reports, also on a schedule.',
  ],
  moReportsOff: ['Geplante Berichte werden nicht verschickt.', 'Scheduled reports are not sent.'],
  moKnowledge: [
    'Was Agenten über den Kunden wissen sollen.',
    'What agents should know about the client.',
  ],
  moKnowledgeOff: ['Agenten arbeiten ohne dieses Wissen.', 'Agents work without this knowledge.'],

  // What goes on while a module rests, straight from the effects of the server.
  moSchedulesPaused: ['Zeitpläne pausieren.', 'Schedules pause.'],
  moSchedulesPartial: [
    'Zeitpläne laufen ohne diese Daten weiter.',
    'Schedules go on without this data.',
  ],
  moNotificationsPartial: [
    'Schon erstellte Meldungen kommen noch an.',
    'Notifications already created still arrive.',
  ],
  moAgentsContinues: ['Agenten arbeiten ohne diesen Bereich weiter.', 'Agents go on without this area.'],
} as const
