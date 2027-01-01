// Monthly budgets of clients and websites, and the step that raises one before a purchase.
export const budgetMessages = {
  buTitle: ['Budget', 'Budget'],
  buMonthly: ['Monatsbudget', 'Monthly budget'],
  buOf: ['von {amount}', 'of {amount}'],
  buNone: ['Noch keins', 'None yet'],
  buUnread: ['Nicht geladen', 'Not loaded'],
  buUsed: ['Verbraucht', 'Used'],
  buHeld: ['Reserviert', 'Reserved'],
  buFree: ['Frei', 'Free'],
  buChange: ['Ändern', 'Change'],
  buHeldTip: [
    'Für Aufträge, die gerade laufen. Was sie nicht brauchen, wird wieder frei.',
    'For jobs that are running. Whatever they do not need is freed again.',
  ],
  buWhole: ['Ganzer Kunde', 'Whole client'],
  buPerMonth: ['im Monat', 'per month'],
  buByAdmin: ['im Monat, von einem Admin festgelegt', 'per month, set by an admin'],
  buAdminTip: ['Von einem Admin festgelegt.', 'Set by an admin.'],
  buAsClient: ['wie Kunde', 'as client'],
  buLikeClient: ['Wie Kunde', 'As client'],
  buAsClientTip: [
    'Ohne eigenes Budget gilt das vom Kunden.',
    'Without a budget of its own, the client’s budget applies.',
  ],
  buFreeAsClient: [
    'Ohne eigenes Budget gilt der Rest vom Kunden.',
    'Without a budget of its own, what the client has left applies.',
  ],
  buSiteHidden: [
    'Das Budget dieser Website sehen Admins und wer es verwalten darf.',
    'Admins and whoever may manage it can see this website’s budget.',
  ],
  buUnknown: [
    'Der Verbrauch dieses Monats ist gerade nicht bekannt.',
    'This month’s use is not known right now.',
  ],
  buAfter: ['Danach pausieren Käufe bis {date}', 'After that, purchases pause until {date}'],
  buAfterTip: [
    'Käufe und Zeitpläne pausieren dann bis {date}. Alles Kostenlose läuft weiter. Übersprungene Läufe werden nicht nachgeholt.',
    'Purchases and schedules then pause until {date}. Everything free keeps running. Skipped runs are not caught up.',
  ],
  buPaused: ['Käufe und Zeitpläne pausieren bis {date}.', 'Purchases and schedules pause until {date}.'],
  buFreeRuns: ['Kostenloses läuft weiter.', 'Everything free keeps running.'],
  buMeter: [
    '{used} verbraucht, {held} reserviert von {maximum}',
    '{used} used, {held} reserved of {maximum}',
  ],
  buUsedLine: ['{used} verbraucht', '{used} used'],
  buHeldLine: ['{held} reserviert', '{held} reserved'],
  buFreeLine: ['{free} frei', '{free} free'],
  buUsedOwn: ['{used} ohne eigenes Budget', '{used} without its own budget'],
  buUsedOf: ['{used} von {maximum}', '{used} of {maximum}'],
  buEdit: ['Budget ändern', 'Change budget'],
  buEditFor: ['Budget für {name} ändern', 'Change the budget for {name}'],
  buFor: ['Monatsbudget für {name}', 'Monthly budget for {name}'],
  buWithout: ['ohne', 'none'],
  buAmount: ['Betrag', 'Amount'],
  buOther: ['Anderer Betrag', 'Another amount'],
  buSet: ['Festlegen', 'Set'],
  buAsk: ['Wie viel darf {name} im Monat kosten?', 'How much may {name} cost per month?'],
  buAskNote: [
    'Im {month} bisher {used}. Ist das Budget aufgebraucht, pausieren Käufe bis zum Monatsende.',
    '{used} so far in {month}. Once the budget is used up, purchases pause until the end of the month.',
  ],
  buAskUnknown: [
    'Ist das Budget aufgebraucht, pausieren Käufe bis zum Monatsende.',
    'Once the budget is used up, purchases pause until the end of the month.',
  ],
  buAskRead: [
    'Festlegen können es Admins und wer den Kunden verwaltet.',
    'Admins and whoever manages the client can set it.',
  ],
  buReadOnly: ['Nur ansehen', 'View only'],
  buReadTip: [
    'Ändern können Admins und wer den Kunden verwaltet.',
    'Admins and whoever manages the client can change it.',
  ],
  buWho: ['Ändern können {names}.', '{names} can change it.'],
  buWhoMore: [
    'Ändern können {names} und {count, plural, one {eine weitere Person} other {# weitere Personen}}.',
    '{names} and {count, plural, one {one other person} other {# others}} can change it.',
  ],
  buCeiling: ['Obergrenze', 'Ceiling'],
  buCeilingTip: [
    'Höher kann niemand ohne Adminrecht gehen. Leer heißt keine Obergrenze.',
    'Nobody without admin rights can go higher. Empty means no ceiling.',
  ],
  buNoCeiling: ['keine', 'none'],
  buInvalid: ['Gib einen Betrag in Euro ein.', 'Enter an amount in euros.'],
  buBelowHeld: [
    '{held} sind gerade reserviert. Darunter geht es erst nach dem Abschluss.',
    '{held} are reserved right now. Going lower works once those jobs are done.',
  ],
  buAboveCeiling: [
    'Höchstens {amount}, von einem Admin festgelegt.',
    'At most {amount}, set by an admin.',
  ],
  buAboveOwnCeiling: [
    'Das liegt über der Obergrenze von {amount}.',
    'That is above the ceiling of {amount}.',
  ],
  buAboveClient: [
    'Höchstens {amount}, so viel hat der ganze Kunde.',
    'At most {amount}, that is what the whole client has.',
  ],
  buAboveOther: [
    'So hoch geht es nicht. Ein Limit darüber lässt weniger zu.',
    'That is too high. A limit above allows less.',
  ],
  buLiftClient: [
    'Ohne Budget gilt nur das Monatslimit der Organisation.',
    'Without a budget, only the organization’s monthly limit applies.',
  ],
  buPlanned: [
    'Im {month} schon {used} verplant. Frei bleiben {rest}.',
    '{used} already planned in {month}. {rest} stay free.',
  ],
  buAtOnce: [
    'Damit ist das Budget sofort aufgebraucht. Käufe pausieren bis {date}.',
    'That uses up the budget at once. Purchases pause until {date}.',
  ],
  buSaved: ['Budget: {amount} im Monat.', 'Budget: {amount} per month.'],
  buLifted: ['Budget entfernt.', 'Budget removed.'],
  buUndone: ['Das Budget ist wieder wie vorher.', 'The budget is back to what it was.'],
  buUndoLate: [
    'Jemand hat das Budget inzwischen geändert. Es bleibt, wie es ist.',
    'Someone changed the budget in the meantime. It stays as it is.',
  ],
  buConflict: [
    'Nicht gespeichert. Jemand hat das Budget gerade geändert, jetzt {amount}.',
    'Not saved. Someone just changed the budget, now {amount}.',
  ],
  buConflictNone: [
    'Nicht gespeichert. Jemand hat das Budget gerade entfernt.',
    'Not saved. Someone just removed the budget.',
  ],
  buFailed: [
    'Das Budget lässt sich gerade nicht laden. Es gilt weiter.',
    'The budget cannot be loaded right now. It still applies.',
  ],

  // A purchase that does not fit.
  buShort: [
    '{scope, select, workspace {Im Budget dieser Website} customer {Im Budget dieses Kunden} daily {Im Tageslimit der Organisation} other {Im Monatslimit der Organisation}} fehlen {amount}',
    '{scope, select, workspace {This website’s budget is} customer {This client’s budget is} daily {The organization’s daily limit is} other {The organization’s monthly limit is}} {amount} short',
  ],
  buEmpty: [
    '{scope, select, workspace {Das Budget dieser Website} customer {Das Budget dieses Kunden} daily {Das Tageslimit der Organisation} other {Das Monatslimit der Organisation}} ist aufgebraucht',
    '{scope, select, workspace {This website’s budget} customer {This client’s budget} daily {The organization’s daily limit} other {The organization’s monthly limit}} is used up',
  ],
  buTight: [
    '{scope, select, workspace {Das Budget dieser Website} customer {Das Budget dieses Kunden} daily {Das Tageslimit der Organisation} organization {Das Monatslimit der Organisation} installation {Ein Limit dieser Installation} member {Dein Betrag für diesen Monat} other {Ein Ausgabelimit}} reicht nicht',
    '{scope, select, workspace {This website’s budget} customer {This client’s budget} daily {The organization’s daily limit} organization {The organization’s monthly limit} installation {A limit of this installation} member {Your amount for this month} other {A spending limit}} is not enough',
  ],
  buRest: ['Noch {rest} frei bis {date}.', '{rest} left until {date}.'],
  buRestOnly: ['Noch {rest} frei.', '{rest} left.'],
  buRestToday: ['Noch {rest} frei bis heute Nacht.', '{rest} left until tonight.'],
  buHidden: [
    'Wie viel noch frei ist, sehen nur Personen mit Zugriff auf die Finanzen.',
    'Only people with access to the finances can see how much is left.',
  ],
  buNew: ['Neues Budget', 'New budget'],
  buNewLimit: ['Neues Limit', 'New limit'],
  buRaise: ['Anheben', 'Raise'],
  buBefore: [
    'Bisher {amount} {period, select, daily {am Tag. Gilt auch für die nächsten Tage.} other {im Monat. Gilt auch für die nächsten Monate.}}',
    '{amount} {period, select, daily {per day so far. Also applies to the coming days.} other {per month so far. Also applies to the coming months.}}',
  ],
  buLeast: [
    'Mindestens {amount}, sonst reicht es nicht.',
    'At least {amount}, otherwise it is not enough.',
  ],
  buLate: [
    'Noch nicht geändert. Jemand hat es gerade auf {amount} gesetzt.',
    'Not changed yet. Someone just set it to {amount}.',
  ],
  buEnough: ['Das Budget reicht jetzt', 'The budget is enough now'],
  buEnoughFor: [
    '{amount} {period, select, daily {am Tag} other {im Monat}} für {scope, select, workspace {diese Website} customer {den ganzen Kunden} other {die ganze Organisation}}. Frei nach dem Kauf: {rest}.',
    '{amount} {period, select, daily {per day} other {per month}} for {scope, select, workspace {this website} customer {the whole client} other {the whole organization}}. Left after the purchase: {rest}.',
  ],
  buCanClient: [
    'Anheben können Admins und wer den Kunden verwaltet.',
    'Admins and whoever manages the client can raise it.',
  ],
  buCanSite: [
    'Anheben können Admins und wer das Budget dieser Website verwalten darf.',
    'Admins and whoever may manage this website’s budget can raise it.',
  ],
  buCanOwner: [
    'Anheben kann ein Inhaber der Organisation.',
    'An owner of the organization can raise it.',
  ],
  buCanAdmin: [
    'Anheben können Inhaber und Admins der Organisation.',
    'Owners and admins of the organization can raise it.',
  ],
  buCanHost: [
    'Anheben kann der Betreiber der Installation.',
    'The operator of the installation can raise it.',
  ],
  buCanOther: ['Anheben kann, wer dieses Limit gesetzt hat.', 'Whoever set this limit can raise it.'],
  buCan: ['Anheben können {names}.', '{names} can raise it.'],
  buCanMore: [
    'Anheben können {names} und {count, plural, one {eine weitere Person} other {# weitere Personen}}.',
    '{names} and {count, plural, one {one other person} other {# others}} can raise it.',
  ],
  buAtCeiling: [
    'Höchstens {amount}, von einem Admin festgelegt. Mehr können nur Admins freigeben.',
    'At most {amount}, set by an admin. Only admins can allow more.',
  ],
  buAtOwnCeiling: [
    'Die Obergrenze liegt bei {amount}. Du änderst sie auf der Seite des Kunden oder in den Einstellungen der Website.',
    'The ceiling is {amount}. You change it on the page of the client or in the settings of the website.',
  ],
  buOtherShort: [
    'Anheben allein reicht nicht. Ein weiteres Limit lässt diesen Kauf nicht zu.',
    'Raising it is not enough. Another limit does not allow this purchase.',
  ],
  buLess: ['Nur {count}', 'Only {count}'],
  buLessFor: ['Nur {count} · {price}', 'Only {count} · {price}'],
  buLessTip: [
    'Die ersten {count} deiner Auswahl. Danach siehst du den neuen Preis und kaufst mit einem weiteren Klick.',
    'The first {count} of your selection. You then see the new price and buy with another click.',
  ],
  buFits: ['{count} von {all} passen ins Budget', '{count} of {all} fit the budget'],
  buFitsTip: ['Die ersten deiner Auswahl.', 'The first of your selection.'],
  buAll: ['Doch alle {all}', 'All {all} after all'],
} as const
