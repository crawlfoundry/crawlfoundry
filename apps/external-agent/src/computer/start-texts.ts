export const texts = {
  de: {
    linked: (team: string) => `1/3  Verbunden mit ${team}`,
    loading: (label: string, maker: string) => `2/3  ${label} wird direkt von ${maker} geladen`,
    ready: (label: string, version: string) => `2/3  ${label} ${version} geladen und geprüft`,
    choose: (maker: string) => `3/3  Bei ${maker} anmelden`,
    options: ['Mit API-Schlüssel', 'Mit deinem Abo (Vorschau)', 'Andere Anmeldearten zeigen'],
    pick: 'Auswahl, Eingabetaste für 1: ',
    preview:
      'Die Anmeldung mit einem Abo ist eine Vorschau und hier noch ausgeschaltet. Du brauchst einen API-Schlüssel.',
    note: (maker: string) =>
      `Du meldest dich direkt bei ${maker} an. Crawl Foundry sieht deine Zugangsdaten nicht.`,
    already: (label: string) => `Du bist in ${label} schon angemeldet.`,
    key: 'API-Schlüssel einfügen (bleibt unsichtbar): ',
    done: 'Fertig. Du kannst dieses Fenster schließen und in Crawl Foundry weitermachen.',
    failed: 'Die Anmeldung wurde nicht abgeschlossen. Starte denselben Befehl noch einmal.',
  },
  en: {
    linked: (team: string) => `1/3  Connected to ${team}`,
    loading: (label: string, maker: string) => `2/3  Loading ${label} directly from ${maker}`,
    ready: (label: string, version: string) => `2/3  ${label} ${version} loaded and verified`,
    choose: (maker: string) => `3/3  Sign in to ${maker}`,
    options: ['With an API key', 'With your subscription (preview)', 'Show other sign-in methods'],
    pick: 'Choose, press Enter for 1: ',
    preview:
      'Signing in with a subscription is a preview and still switched off here. You need an API key.',
    note: (maker: string) =>
      `You sign in directly with ${maker}. Crawl Foundry never sees your credentials.`,
    already: (label: string) => `You are already signed in to ${label}.`,
    key: 'Paste your API key (stays hidden): ',
    done: 'Done. You can close this window and continue in Crawl Foundry.',
    failed: 'Sign-in was not completed. Run the same command again.',
  },
}
export type Texts = (typeof texts)['de']

// Before pairing the language of the person is unknown, so both are shown.
export const problems = {
  offline:
    'Das Paket startet nicht. Prüfe, ob Docker läuft. / The package does not start. Check that Docker is running.',
  usage:
    'Kopiere den vollständigen Befehl aus Crawl Foundry. / Copy the full command from Crawl Foundry.',
  address:
    'Diese Adresse ist nicht erlaubt. Nötig ist https. / This address is not allowed. It needs https.',
  other:
    'Dieser Computer gehört zu einer anderen Crawl-Foundry-Adresse. Entferne ihn dort zuerst. / This computer belongs to another Crawl Foundry address. Remove it there first.',
  code: 'Der Code ist abgelaufen oder schon benutzt. Hol dir in Crawl Foundry einen neuen. / The code has expired or was used. Get a new one in Crawl Foundry.',
  package:
    'Dieses Paket ist zu alt. Aktualisiere es mit dem Befehl aus Crawl Foundry. / This package is too old. Update it with the command from Crawl Foundry.',
  server: 'Crawl Foundry ist gerade nicht erreichbar. / Crawl Foundry cannot be reached right now.',
  digest:
    'Die geladene Datei stimmt nicht mit der geprüften Version überein. Sie wurde gelöscht. / The loaded file does not match the verified version. It was deleted.',
  not_released: 'Diese Version ist noch nicht freigegeben. / This version is not released yet.',
  download:
    'Das Programm konnte nicht geladen werden. Prüfe deine Internetverbindung. / The program could not be loaded. Check your internet connection.',
  archive:
    'Das geladene Programm lässt sich nicht entpacken. Starte denselben Befehl noch einmal. / The loaded program cannot be unpacked. Run the same command again.',
}
