import { html, raw } from 'hono/html'

type Language = 'de' | 'en'
type Answer = 'accepted' | 'declined' | 'alertAccepted' | 'expired' | 'alertExpired'

const words = {
  de: {
    ask: 'Möchtest du Berichte per E-Mail erhalten?',
    about: 'Berichte für',
    from: 'Versandt von',
    detail: 'Ein Ja gilt auch für alle weiteren Berichte zu dieser Website.',
    yes: 'Berichte erhalten',
    note: 'Du erwartest keine Berichte? Dann schließe diese Seite einfach.',
    stopAsk: 'Berichte abbestellen?',
    stopDetail: 'Danach bekommst du von dieser Organisation keine Berichte mehr, zu keiner Website.',
    stop: 'Berichte abbestellen',
    alertAsk: 'Möchtest du Alarme und Zusammenfassungen per E-Mail erhalten?',
    alertDetail: 'Bestätige nur, wenn du diese Nachrichten erwartest.',
    alertYes: 'Alarme erhalten',
    script: 'Bitte aktiviere JavaScript und öffne den Link aus der E-Mail erneut.',
    retry: [
      'Die Seite ist gerade nicht erreichbar',
      'Öffne den Link aus der E-Mail in ein paar Minuten erneut.',
    ],
    accepted: [
      'Du erhältst künftig Berichte',
      'Wartet schon einer, kommt er in Kürze. Du kannst diese Seite schließen.',
    ],
    declined: ['Du erhältst keine Berichte mehr', 'Du kannst diese Seite schließen.'],
    alertAccepted: [
      'Du erhältst künftig Alarme und Zusammenfassungen',
      'Du kannst diese Seite schließen.',
    ],
    expired: ['Dieser Link gilt nicht mehr', 'Bitte die Agentur um einen neuen Link.'],
    alertExpired: ['Dieser Link gilt nicht mehr', 'Du kannst diese Seite schließen.'],
  },
  en: {
    ask: 'Would you like to receive reports by email?',
    about: 'Reports for',
    from: 'Sent from',
    detail: 'One yes also covers all future reports for this website.',
    yes: 'Receive reports',
    note: 'Not expecting any reports? Then simply close this page.',
    stopAsk: 'Unsubscribe from reports?',
    stopDetail: 'You will no longer receive reports from this organization, for any website.',
    stop: 'Unsubscribe from reports',
    alertAsk: 'Would you like to receive alerts and summaries by email?',
    alertDetail: 'Only confirm if you expect these messages.',
    alertYes: 'Receive alerts',
    script: 'Enable JavaScript and reopen the link in your email.',
    retry: [
      'This page is temporarily unavailable',
      'Open the link in your email again in a few minutes.',
    ],
    accepted: [
      'You will receive reports',
      'If one is waiting, it arrives shortly. You can close this page.',
    ],
    declined: ['You will no longer receive reports', 'You can close this page.'],
    alertAccepted: ['You will receive alerts and summaries', 'You can close this page.'],
    expired: ['This link has expired', 'Ask the agency for a new link.'],
    alertExpired: ['This link has expired', 'You can close this page.'],
  },
} as const

// Colors of packages/ui/src/theme-base.css. The page has no switch and follows the system.
const styles = `
:root{color-scheme:light dark;--bg:hsl(216 29% 97.4%);--surface:#fff;--fg:hsl(220 36% 14%);--sub:hsl(217 13% 41%);
--line:hsl(215 23% 89%);--primary:hsl(175 91% 25%);--on:#fff;--teal:hsl(177 98% 22%);--soft:hsl(171 59% 94%);
--warn:#9e5d0f;--warn-soft:#faefe5}
@media (prefers-color-scheme:dark){:root{--bg:hsl(219 30% 9%);--surface:hsl(219 25% 13%);--fg:hsl(212 33% 94%);
--sub:hsl(215 17% 69%);--line:hsl(216 20% 23%);--primary:hsl(173 65% 58%);--on:#0f2521;--teal:hsl(171 78% 72%);
--soft:hsl(177 49% 18%);--warn:#f7c15d;--warn-soft:#3a3326}}
*{box-sizing:border-box;margin:0}
body{min-height:100dvh;display:grid;place-content:center;justify-items:center;gap:20px;padding:24px 16px;
background:var(--bg);color:var(--fg);font:16px/1.5 system-ui,sans-serif}
main{width:min(480px,calc(100vw - 32px));display:grid;align-content:center;padding:40px 36px;
border:1px solid var(--line);border-radius:14px;background:var(--surface);text-align:center}
section{display:grid;justify-items:center;gap:12px}
section[hidden]{display:none}
main:has(form):not(:has(section:not([hidden]))){visibility:hidden}
noscript{visibility:visible}
.facts{width:100%;padding:12px 16px;border:1px solid var(--line);border-radius:9px;overflow-wrap:anywhere}
.facts b{display:block;color:var(--fg);font-size:18px}
.mark{display:grid;place-items:center;width:48px;height:48px;border-radius:12px;background:var(--soft);color:var(--teal)}
.mark.warn{background:var(--warn-soft);color:var(--warn)}
h1{margin-top:4px;font-size:22px;line-height:1.3;text-wrap:balance}
p{color:var(--sub);text-wrap:pretty}
button{width:100%;min-height:48px;margin-top:12px;padding:0 20px;border:0;border-radius:9px;background:var(--primary);
color:var(--on);font:600 16px/1.2 system-ui,sans-serif;cursor:pointer}
button:hover{filter:brightness(1.08)}
button:focus-visible{outline:3px solid var(--teal);outline-offset:3px}
small{color:var(--sub);font-size:14px}
footer{color:var(--sub);font-size:14px;font-weight:600}
@media (max-width:480px){main{padding:32px 20px}}
`
const icons = {
  mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/>',
  done: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  bell: '<path d="M6 9a6 6 0 0 1 12 0c0 6 2.5 7.5 2.5 7.5h-17S6 15 6 9M10.5 20a1.8 1.8 0 0 0 3 0"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
} as const
const mark = (icon: keyof typeof icons, tone = '') =>
  html`<span class="mark ${tone}"
    ><svg
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      ${raw(icons[icon])}
    </svg></span
  >`

const facts = (w: (typeof words)[Language]) =>
  html`<p class="facts">
    ${w.about} <b data-domain></b><small>${w.from} <span data-host></span></small>
  </p>`

const page = (language: Language, nonce: string, title: string, content: unknown) =>
  html`<!doctype html>
    <html lang="${language}">
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <title>${title} · Crawl Foundry</title>
      <style nonce="${nonce}">
        ${raw(styles)}
      </style>
      <body>
        <main>${content}</main>
        <footer>Crawl Foundry</footer>
      </body>
    </html>`

export function reportPage(language: Language, nonce: string) {
  const w = words[language]
  return page(
    language,
    nonce,
    w.ask,
    html`<form method="post">
        <input type="hidden" name="proof" />
        <section hidden>
          ${mark('mail')}
          <h1>${w.ask}</h1>
          ${facts(w)}
          <p>${w.detail}</p>
          <button hidden name="answer" value="yes">${w.yes}</button>
          <small>${w.note}</small>
        </section>
        <section hidden>
          ${mark('bell')}
          <h1>${w.alertAsk}</h1>
          <p>${w.alertDetail}</p>
          <button hidden name="answer" value="alerts">${w.alertYes}</button>
        </section>
        <section hidden>
          ${mark('mail')}
          <h1>${w.stopAsk}</h1>
          ${facts(w)}
          <p>${w.stopDetail}</p>
          <button hidden name="answer" value="no">${w.stop}</button>
        </section>
      </form>
      <section hidden id="expired">
        ${mark('clock', 'warn')}
        <h1>${w.expired[0]}</h1>
        <p>${w.expired[1]}</p>
      </section>
      <section hidden id="retry">
        ${mark('clock', 'warn')}
        <h1>${w.retry[0]}</h1>
        <p>${w.retry[1]}</p>
      </section>
      <noscript><p>${w.script}</p></noscript>
      <script nonce="${nonce}">
        const proof = location.hash.slice(1)
        history.replaceState(null, '', location.pathname)
        document.querySelector('input').value = proof
        const choice = proof.startsWith('alert-') ? 'alerts' : proof.startsWith('stop-') ? 'no' : 'yes'
        const show = () => {
          const button = document.querySelector('[value=' + choice + ']')
          button.hidden = false
          button.closest('section').hidden = false
        }
        if (choice === 'alerts') show()
        else
          fetch(location.pathname, {
            method: 'POST',
            body: new URLSearchParams({ proof, answer: 'preview' }),
          })
            .then((response) => (response.ok ? response.json() : Promise.reject(response.status)))
            .then((labels) => {
              if (
                typeof labels.domain !== 'string' ||
                typeof labels.host !== 'string' ||
                !labels.domain ||
                !labels.host
              ) {
                document.getElementById('retry').hidden = false
                return
              }
              for (const at of document.querySelectorAll('[data-domain]')) at.textContent = labels.domain
              for (const at of document.querySelectorAll('[data-host]')) at.textContent = labels.host
              show()
            })
            .catch((status) => {
              document.getElementById(status === 400 ? 'expired' : 'retry').hidden = false
            })
      </script>`,
  )
}

export function answerPage(language: Language, nonce: string, answer: Answer) {
  const [title, text] = words[language][answer]
  return page(
    language,
    nonce,
    title,
    html`<section>
      ${answer === 'expired' || answer === 'alertExpired' ? mark('clock', 'warn') : mark('done')}
      <h1>${title}</h1>
      <p>${text}</p>
    </section>`,
  )
}
