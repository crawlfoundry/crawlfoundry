export const distance = (metres: number, locale: string) =>
  metres < 950
    ? (Math.round(metres / 10) * 10).toLocaleString(locale) + '\u00a0m'
    : (metres / 1000).toLocaleString(locale, { maximumFractionDigits: 1 }) + '\u00a0km'
