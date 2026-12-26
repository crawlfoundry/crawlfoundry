import { shiftDay } from '@crawlfoundry/contracts/monitoring'

// Which saved lists a comparison reads. to names the newest day a list may have.
type List = { day: string; whole: boolean }
type Read<T> = (to: string) => Promise<T | undefined>
type Days = { from?: string | undefined; to?: string | undefined }
// Partial lists that are skipped at most to find a complete one.
const steps = 8
// With days the newest list up to each of them. Without days the last two complete lists, because
// only those prove what came and went, else simply the last two.
export async function listPair<T extends List>(read: Read<T>, { from, to }: Days, today: string) {
  if (from && to) {
    const later = await read(to)
    const found = later && (await read(from))
    return { later, earlier: found && found.day < later.day ? found : undefined }
  }
  const lists: T[] = []
  const whole = () => lists.filter((list) => list.whole)
  for (let next = today; lists.length < steps && whole().length < 2;) {
    const list = await read(next)
    if (!list) break
    lists.push(list)
    next = shiftDay(list.day, -1)
  }
  const [later, earlier] = whole().length > 1 ? whole() : lists
  return { later, earlier }
}
