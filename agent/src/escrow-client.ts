// Depositor for the escrow's custody capability (the escrow's contract, consumed and never
// changed here): PUT /v1/sessions with the allowlisted body { room_id, session_id, addressed,
// session }. 201 created and 200 exists are BOTH success (the escrow's idempotent write-once);
// any other status becomes an error for the loop's retry. The error carries only the status,
// never a response body or key material (the escrow's log discipline).

import type { SessionExportEntry } from './custody-loop.ts'

export function escrowDepositor(
  baseUrl: string,
  token: string,
): (entry: SessionExportEntry, addressed: string[]) => Promise<'created' | 'exists'> {
  return async (entry, addressed) => {
    const res = await fetch(`${baseUrl}/v1/sessions`, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        room_id: entry.room_id,
        session_id: entry.session_id,
        addressed,
        session: entry,
      }),
    })
    if (res.status === 201) return 'created'
    if (res.status === 200) return 'exists'
    throw new Error(`escrow deposit -> ${res.status}`)
  }
}
