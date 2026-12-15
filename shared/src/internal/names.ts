// The one name-collision rule of the product: two names collide when they are equal after canonical
// decomposition without combining marks, lower case, hyphen read as space, runs of white space joined
// and the ends trimmed. The org service keeps a copy of this function (org/src/names.ts), since it
// imports no other package; both run the same vector table in their unit tests.
export function normalizeName(name: string): string {
  return name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/-/g, ' ').replace(/\s+/g, ' ').trim()
}
