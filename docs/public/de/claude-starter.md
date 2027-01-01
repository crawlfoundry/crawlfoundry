# Claude auf deinem Computer

Der Starter nutzt dein Claude-Abo für deine eigenen Chatfragen, Firmentexte und Antwortvorschläge auf Rezensionen. Das geht in der Cloud und im Eigenbetrieb. Deine Organisation muss die Funktion für die Website erlauben. Für den Chat muss auch der Chatdienst laufen.

## Verbinden

1. Installiere Node.js 24 ab 24.15 und Claude Code auf deinem Computer mit Windows, macOS oder Linux. Nutze die offizielle Ausgabe von Claude Code am üblichen Speicherort. Du brauchst Version 2.1.354 oder neuer aus der Reihe 2.x. Melde dich direkt in Claude Code mit deinem Abo an.
2. Wähle im Chat oder unter **Mein Konto** **KI verbinden** und dann Claude. Kopiere deinen persönlichen Befehl. Prüfe die Adresse deiner Installation. Führe den Befehl nur auf deinem eigenen Computer aus. Der Code gilt einmal für fünf Minuten. Teile ihn mit niemandem.
3. Vergleiche den angezeigten Namen und die App-Adresse mit deinem Konto. Wenn etwas nicht stimmt, schließe das Fenster sofort. Sonst lass es offen.
4. **Wieder öffnen.** Kopiere den Befehl aus Crawl Foundry und führe ihn im Terminal aus. Kopiere nach einem Update deiner Installation den neuen Befehl aus der App. Du kannst dein Gerät in Crawl Foundry trennen. Verbinde es nach 90 Tagen erneut.

Unter **Mein Konto** und über dem Feld für deine Frage siehst du, ob dein Computer verbunden und bereit ist. Wenn du dein Passwort änderst oder zurücksetzt oder dein Konto gesperrt wird, trennt Crawl Foundry dein Gerät. Fordere nach der Anmeldung einen neuen Befehl an. Beendest du nur eine andere Sitzung, bleibt dein Gerät verbunden.

Du brauchst kein Docker. Der Starter prüft vor jeder Anfrage, ob du angemeldet bist und deine Version unterstützt wird. Deine Claude-Anmeldung bleibt bei Claude Code. Der Starter speichert nur die Adresse deiner Installation, den Geräteschlüssel, dessen Ablauf und einen Prüfwert für dein Claude-Konto auf deinem Computer.

## Wenn dein Computer aus ist

Nach 45 Sekunden ohne Lebenszeichen kannst du keine neue Frage absenden. Öffne den Starter und prüfe die Verbindung erneut. Eine nicht gesendete Frage wird später nicht automatisch gestellt. Ein Text darf bis zu 24 Stunden warten. Verliert der Server bei einem Neustart den Auftrag, vermerkt er die Unterbrechung. Er sendet den Auftrag kein zweites Mal. Prüfe die letzten Abbrüche, bevor du den Text neu bestellst. Verbinde den Starter nach einem Wechsel deines Claude-Kontos erneut. Einen wartenden Text brichst du neben seinem Knopf ab. Bei einem Abbruch kann Claude bereits einen Teil deines Kontingents verbraucht haben.

Crawl Foundry berechnet für diese Anfragen keine KI-Kosten. Die Grenzen deines Abos gelten. Ist dein Kontingent erschöpft oder musst du dich erneut anmelden, gibt es keinen automatischen Wechsel auf Guthaben oder einen anderen Zugang.

## Was Claude sehen kann

Claude erhält die Frage oder die für den Text ausgewählten Inhalte. Im Chat darf Claude freigegebene Daten der aktuellen Website lesen, Ansichten zeigen, nachfragen und Vorschläge machen. Claude kann nichts kaufen oder ändern. Für Texte gibt es keinen Zugriff auf die Website. Auch Rezensionen können irreführende Anweisungen enthalten. Prüfe den Vorschlag vor der Veröffentlichung.

Der Starter arbeitet in einem leeren Ordner und schaltet persönliche Erweiterungen und Dateizugriffe für den Auftrag aus. Claude Code läuft mit deinen Benutzerrechten. Ein Fehler im Programm könnte deshalb andere Daten auf dem Computer betreffen. Für geplante Agentenaufgaben gibt es weiterhin das [getrennte Paket](external-agent.md).
