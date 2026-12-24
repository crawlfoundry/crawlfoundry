// One wording for every field that takes a website (domain-field.tsx).
export const domainInputMessages = {
  diAddress: ['Adresse der Website', 'Website address'],
  diPlaceholder: ['dein-shop.de', 'your-store.com'],
  diAsk: ['Meinst du {domain}?', 'Do you mean {domain}?'],
  diEmpty: [
    'Jede Seite der Website reicht, auch eine Unterseite.',
    'Any page of the website will do, including a subpage.',
  ],
  diIncomplete: [
    'Da fehlt noch die Endung, zum Beispiel .de.',
    'The ending is still missing, for example .com.',
  ],
  diPrivate: [
    'Diese Adresse gibt es nur in einem internen Netz. Nimm die öffentliche Adresse der Website.',
    'This address only exists on an internal network. Use the public address of the website.',
  ],
  diMailbox: [
    'Das ist ein E-Mail-Postfach. Nimm die Adresse der Website.',
    'This is an email inbox. Use the address of the website.',
  ],
  diSearch: [
    'Das ist eine Suchergebnisseite. Öffne den Treffer und kopiere dort die Adresse.',
    'This is a search results page. Open the result and copy the address there.',
  ],
  diSeveral: [
    'Hier stehen mehrere Websites. Gib eine nach der anderen ein.',
    'There are several websites here. Enter them one at a time.',
  ],
  diUnreadable: [
    'Darin steht keine Website. Ein Beispiel ist dein-shop.de.',
    'There is no website in this text. An example is your-store.com.',
  ],
} as const
