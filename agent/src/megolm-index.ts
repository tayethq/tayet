// Initial index of a session from the Megolm export. The export's JSON does NOT carry a
// `first_known_index` field in the clear: the index lives in the first bytes of the
// `session_key` blob (Megolm export format: 1 version byte + big-endian u32 index + rest of
// the ratchet). The decoding was confirmed on a real export, which returned
// `{"export_version_byte":1,"first_known_index":0}` for a member present at birth.
//
// The deposit filter depends on this: index 0 = session received at BIRTH (full coverage →
// deposits); index N>0 = session received mid-ratchet (the room predates the custody account's
// entry; Megolm does not go backwards, so the material does not cover messages 0..N-1 →
// skips). An undecodable blob returns null: never deposit what cannot be read (the caller
// treats null as a skip, with a signal).

export function firstKnownIndexOf(sessionKeyB64: string): number | null {
  if (sessionKeyB64.length === 0) return null
  const blob = Buffer.from(sessionKeyB64, 'base64')
  // 1 version byte + 4 index bytes; anything shorter is not a Megolm export.
  if (blob.length < 5) return null
  return blob.readUInt32BE(1)
}
