// German names of towns the supplier lists in English or without umlauts. Our own
// short list, keyed by the exact supplier name. A key it does not know has no effect.
const nrw = ',North Rhine-Westphalia,Germany'
const bavaria = ',Bavaria,Germany'
const wuerttemberg = ',Baden-Wurttemberg,Germany'
const saxony = ',Lower Saxony,Germany'
export const placeLabels: Readonly<Record<string, string>> = {
  ['Munich' + bavaria]: 'München',
  ['Nuremberg' + bavaria]: 'Nürnberg',
  ['Wurzburg' + bavaria]: 'Würzburg',
  ['Furth' + bavaria]: 'Fürth',
  ['Cologne' + nrw]: 'Köln',
  ['Dusseldorf' + nrw]: 'Düsseldorf',
  ['Munster' + nrw]: 'Münster',
  ['Monchengladbach' + nrw]: 'Mönchengladbach',
  ['Gutersloh' + nrw]: 'Gütersloh',
  ['Hanover' + saxony]: 'Hannover',
  ['Brunswick' + saxony]: 'Braunschweig',
  ['Osnabruck' + saxony]: 'Osnabrück',
  ['Gottingen' + saxony]: 'Göttingen',
  ['Luneburg' + saxony]: 'Lüneburg',
  ['Tubingen' + wuerttemberg]: 'Tübingen',
  'Lubeck,Schleswig-Holstein,Germany': 'Lübeck',
  'Saarbrucken,Saarland,Germany': 'Saarbrücken',
  'Vienna,Vienna,Austria': 'Wien',
  'Zurich,Zurich,Switzerland': 'Zürich',
  'Geneva,Geneva,Switzerland': 'Genf',
}
