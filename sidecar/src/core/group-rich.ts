// A shallow message copy keeps the flattened rich array and its marker.
const groupRich = new WeakSet<object>()

export function markGroupRich(rich: object): void {
  groupRich.add(rich)
}

export function hasGroupRich(rich: object): boolean {
  return groupRich.has(rich)
}
