# Displays and guides for agents · Anzeigen und Anleitungen für Agenten

Status · Accepted · Angenommen

## English

### Decision

**A display is a picture of an answer, never a second way in.** It follows the stable MCP Apps standard of 2026-01-26. It gets the answer of its tool from the chat program and asks the program to call further tools. It holds no access data, and the server cannot tell a press from a call by the agent. So a purchase from a display needs the budget of the connection or the approval of a person, like any other. The amount stands on the button.

**The text stays complete.** The display hangs on the tools that read data, not on tools of its own. The answer is the same with and without it. Programs that do not know displays ignore the link.

**Each display is one file of at most 60 kB.** `apps/web/displays.mjs` builds every file in `apps/web/src/displays` into a page with its script, its styles and only the colors, words and rules it uses. The page allows nothing but its own script and style by checksum, and no connections. Its address carries a checksum of the content, so programs fetch a changed page. An older address answers with the current page.

**No React and no markup.** Elements are made with `textContent` only. Text from websites and AI answers cannot become part of the page. The only values of an answer that reach a style are the colors of the agency in a report. They are checked as six digits and for contrast, and the font is one of three names. A test forbids `innerHTML` and its relatives, another feeds attacks into every display.

**A display declares what it shows and calls.** `shows` names tools, `calls` names tools its buttons may use. The server passes on which of them the connection may use, and the other buttons do not appear. When it opens, a display calls nothing on its own, with one exception: if the answer left out columns of a list to stay short, the display reads them for the same rows with the same tool. Columns the agent chose stay as they are.

**Guides are part of the product.** Their source is `packages/knowledge/plugin/skills`. `tools/pack-guides.mjs` packs them for the server. A connection hands them out through the skills extension of MCP, `seo_knowledge` reads them for every program and the same folder is the plugin. A guide names tools, order, costs and when a person decides. What is true about SEO stays in the knowledge. A test compares the packed texts and checks that every named tool, view and field exists.

### Rejected

- **The package `ext-apps` and React.** Both would take most of the 60 kB for a bridge of 200 lines.
- **Own tools only for showing.** Each takes room in every conversation, and the same data would pass the model twice.
- **`ui.domain`.** Programs compute the value differently and show an error when it does not match. It is only needed for sign-ins inside a display.
- **The connection inside the plugin.** The address differs per installation, and a program that has both would list every tool twice.

## Deutsch

### Entscheidung

**Eine Anzeige ist ein Bild einer Antwort, nie ein zweiter Zugang.** Sie folgt dem stabilen Standard MCP Apps vom 26.01.2026. Sie bekommt die Antwort ihres Werkzeugs vom Chatprogramm und bittet es, weitere Werkzeuge aufzurufen. Zugangsdaten hat sie keine, und der Server kann einen Knopfdruck nicht von einem Aufruf des Agenten unterscheiden. Ein Kauf aus einer Anzeige braucht darum wie jeder andere das Budget der Verbindung oder die Freigabe einer Person. Der Betrag steht auf dem Knopf.

**Der Text bleibt vollständig.** Die Anzeige hängt an den Werkzeugen, die Daten lesen, nicht an eigenen. Die Antwort ist mit und ohne sie dieselbe. Programme, die keine Anzeigen kennen, übergehen den Verweis.

**Jede Anzeige ist eine Datei mit höchstens 60 kB.** `apps/web/displays.mjs` baut jede Datei aus `apps/web/src/displays` zu einer Seite mit ihrem Skript, ihrem Stil und nur den Farben, Texten und Regeln, die sie benutzt. Die Seite erlaubt per Prüfsumme nur ihr eigenes Skript und ihren eigenen Stil und keine Verbindungen. Ihre Adresse trägt eine Prüfsumme des Inhalts, damit Programme eine geänderte Seite holen. Eine ältere Adresse liefert die heutige Seite.

**Kein React und kein Markup.** Elemente entstehen nur über `textContent`. Text aus Websites und KI-Antworten kann nicht Teil der Seite werden. Nur die Farben der Agentur gelangen aus einer Antwort in den Stil eines Berichts. Sie werden als sechs Ziffern und auf Kontrast geprüft, die Schrift ist einer von drei Namen. Ein Test verbietet `innerHTML` und Verwandte, ein weiterer gibt Angriffe in jede Anzeige.

**Eine Anzeige nennt, was sie zeigt und aufruft.** `shows` nennt Werkzeuge, `calls` die Werkzeuge ihrer Knöpfe. Der Server gibt weiter, welche davon die Verbindung nutzen darf, die übrigen Knöpfe erscheinen nicht. Beim Öffnen ruft eine Anzeige von sich aus nichts auf, mit einer Ausnahme: Hat die Antwort Spalten einer Liste weggelassen, um kurz zu bleiben, liest die Anzeige sie für dieselben Zeilen mit demselben Werkzeug nach. Spalten, die der Agent gewählt hat, bleiben, wie sie sind.

**Anleitungen gehören zum Produkt.** Ihre Quelle ist `packages/knowledge/plugin/skills`. `tools/pack-guides.mjs` packt sie für den Server. Eine Verbindung gibt sie über die Skills-Erweiterung von MCP aus, `seo_knowledge` liest sie für jedes Programm vor, und derselbe Ordner ist das Plugin. Eine Anleitung nennt Werkzeuge, Reihenfolge, Kosten und wann ein Mensch entscheidet. Was in der SEO gilt, bleibt im Wissen. Ein Test vergleicht die gepackten Texte und prüft, dass es jedes genannte Werkzeug, jede Ansicht und jedes Feld gibt.

### Verworfen

- **Das Paket `ext-apps` und React.** Beides würde den größten Teil der 60 kB für eine Brücke von 200 Zeilen brauchen.
- **Eigene Werkzeuge nur zum Zeigen.** Jedes nimmt Platz in jedem Gespräch, und dieselben Daten müssten zweimal durch das Modell.
- **`ui.domain`.** Programme berechnen den Wert unterschiedlich und zeigen einen Fehler, wenn er nicht passt. Nötig ist er nur für Anmeldungen in einer Anzeige.
- **Die Verbindung im Plugin.** Die Adresse ist je Installation anders, und ein Programm mit beidem würde jedes Werkzeug doppelt führen.
