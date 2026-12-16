export const accountMessages = {
  acInactive: [
    'Du bist derzeit keiner aktiven Organisation zugeordnet. Persönliche Einstellungen sind wieder verfügbar, sobald du einer Organisation beitrittst oder eine eigene anlegst.',
    'You have no active organization membership. Personal settings will be available when you join an organization or create your own.',
  ],

  acDefaults: ['Kontovorgabe', 'Account default'],
  acApplyDefault: ['Als Kontovorgabe speichern', 'Save as account default'],
  acUpdateDefault: ['Vorgabe aktualisieren', 'Update default'],
  acDropDefault: ['Nur diesen Browser verwenden', 'Use browser settings'],
  acLocalChoice: [
    'Die Auswahl gilt in diesem Browser für dein Konto. Speichere sie als Vorgabe, um sie auch auf anderen Geräten zu verwenden.',
    'This browser remembers your choices for this account. Save them as a default to use them on your other devices.',
  ],
  acRemoteChoice: [
    '{locale} · {theme}. Beim Laden gilt diese Vorgabe auf allen Geräten. Änderungen kannst du hier übernehmen.',
    '{locale} · {theme}. This default applies when you load the app on any device. You can save changes here.',
  ],
  acDefaultSaved: ['Kontovorgabe gespeichert.', 'Account default saved.'],
  acDefaultRemoved: [
    'Kontovorgabe entfernt. Jeder Browser verwendet wieder seine eigene Auswahl.',
    'Default removed. Each browser uses its own settings again.',
  ],
  acChoiceConflict: [
    'Die Vorgabe hat sich in einer anderen Sitzung geändert. Prüfe den neuen Stand, bevor du speicherst.',
    'Another session changed this default. Check the latest settings before saving again.',
  ],

  acProfile: ['Profil', 'Profile'],
  acSecurity: ['Sicherheit', 'Security'],
  acName: ['Anzeigename', 'Display name'],
  acSaved: ['Profil gespeichert.', 'Profile saved.'],
  acLanguage: ['Sprache', 'Language'],
  acAppearance: ['Sprache und Darstellung', 'Language and appearance'],
  acSessions: ['Sitzungen', 'Sessions'],
  acCheck: ['Sitzungen prüfen', 'Check sessions'],
  acSince: ['Angemeldet seit', 'Signed in since'],
  acUntil: ['Angemeldet bis', 'Signed in until'],
  acOthers: ['Weitere aktive Sitzungen', 'Other active sessions'],
  acRevoke: ['Andere Sitzungen beenden', 'End other sessions'],
  acConfirm: [
    'Du bleibst in diesem Browser angemeldet. In allen anderen Sitzungen musst du dich neu anmelden.',
    'You’ll stay signed in to this browser. You’ll need to sign in again in all other sessions.',
  ],
  acRevoked: ['Andere Sitzungen beendet.', 'Other sessions ended.'],
  acPassword: ['Passwort ändern', 'Change password'],
  acCurrent: ['Aktuelles Passwort', 'Current password'],
  acNew: ['Neues Passwort', 'New password'],
  acRepeat: ['Neues Passwort bestätigen', 'Confirm new password'],
  acPasswordHelp: [
    'Wähle ein neues Passwort mit 12 bis 128 Zeichen. Beim Ändern enden alle anderen Sitzungen.',
    'Choose a new password with 12 to 128 characters. Changing it ends all other sessions.',
  ],
  acDisabled: [
    'Für dieses Konto ist der Passwortwechsel deaktiviert.',
    'Password changes are disabled for this account.',
  ],
  acWrong: ['Das aktuelle Passwort stimmt nicht.', 'The current password is incorrect.'],
  acMismatch: ['Die neuen Passwörter stimmen nicht überein.', 'The new passwords do not match.'],
  acSame: ['Wähle ein anderes Passwort als bisher.', 'Choose a different password.'],
  acChanged: [
    'Passwort geändert und andere Sitzungen beendet.',
    'Password changed and other sessions ended.',
  ],
  acConflict: [
    'Die Änderung konnte nicht gespeichert werden. Prüfe deine Sitzung und versuche es erneut.',
    'Could not save this change. Check your session and try again.',
  ],
} as const
