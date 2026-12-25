// Extracts the addressed set from the `state` of GET /context/{eventId} (the room state AT
// that event; with limit=0 it is exactly the snapshot of the session's birth). A user is
// addressed by a session when they were a member at its birth, so the state at its first event
// is the right one, not the current state. The criterion is the one the SDK uses to share a
// session key (matrix-js-sdk room.js, getEncryptionTargetMembers): `join` + `invite` members;
// leave/ban/knock stay out. The addressing key is the LOCALPART (contract of the escrow's PUT
// /v1/sessions: an mxid with `@`/`:` is a 400), stable in the Tayet directory.
//
// Defensive shape on purpose: the response comes from the homeserver and the deposit is the
// coverage net, so an odd entry is ignored, never inferred.

const MEMBERSHIP_IN = new Set(['join', 'invite'])

export function addressedOf(state: unknown): string[] {
  if (!Array.isArray(state)) return []
  const out = new Set<string>()
  for (const ev of state) {
    if (typeof ev !== 'object' || ev === null) continue
    const { type, state_key, content } = ev as {
      type?: unknown
      state_key?: unknown
      content?: unknown
    }
    if (type !== 'm.room.member') continue
    if (typeof state_key !== 'string' || !state_key.startsWith('@')) continue
    if (typeof content !== 'object' || content === null) continue
    const membership = (content as { membership?: unknown }).membership
    if (typeof membership !== 'string' || !MEMBERSHIP_IN.has(membership)) continue
    const colon = state_key.indexOf(':')
    const localpart = colon === -1 ? state_key.slice(1) : state_key.slice(1, colon)
    if (localpart.length === 0) continue
    out.add(localpart)
  }
  return [...out].sort()
}
