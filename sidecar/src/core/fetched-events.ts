import { MatrixEvent, MatrixEventEvent, RelationType, type IEvent, type IUnsigned, type MatrixClient } from 'matrix-js-sdk'
import { DecryptionFailureCode } from 'matrix-js-sdk/lib/crypto-api/index.js'
import { editAppliesTo } from '@tayet/shared/internal'

type Client = Pick<MatrixClient, 'decryptEventIfNeeded'> & Partial<Pick<MatrixClient, 'getRoom' | 'getEventMapper'>>
type Raw = Partial<IEvent>
interface SettleOptions {
  mapper?: boolean
  guard?: (event: MatrixEvent) => boolean
}

export interface FetchedEvents {
  settle(raw: Raw, options?: SettleOptions): Promise<MatrixEvent>
}

// These trust failures are removed from the SDK's pending-key sets before Decrypted is emitted.
const discarded = new Set<DecryptionFailureCode | null>([
  DecryptionFailureCode.SENDER_IDENTITY_PREVIOUSLY_VERIFIED,
  DecryptionFailureCode.UNKNOWN_SENDER_DEVICE,
  DecryptionFailureCode.UNSIGNED_SENDER_DEVICE,
])

function withoutReplacement(unsigned: IUnsigned | undefined): IUnsigned | undefined {
  const relations = unsigned?.['m.relations']
  if (relations?.[RelationType.Replace] === undefined) return unsigned
  return { ...unsigned, 'm.relations': { ...relations, [RelationType.Replace]: undefined } }
}

export function createFetchedEvents(client: Client): FetchedEvents {
  const pending = new Map<string, { done: Promise<MatrixEvent>; event: MatrixEvent; check: () => void }>()
  const evict = (id: string): void => {
    const entry = pending.get(id)
    if (entry === undefined) return
    pending.delete(id)
    entry.event.off(MatrixEventEvent.Decrypted, entry.check)
  }

  return {
    async settle(raw, { mapper, guard } = {}) {
      const id = raw.event_id
      const redacted = Boolean(raw.unsigned?.redacted_because)
      if (id !== undefined && redacted) evict(id)
      const kept = id === undefined ? undefined : pending.get(id)
      if (kept !== undefined) return guard?.(kept.event) === false ? kept.event : kept.done

      const local = mapper && id !== undefined && raw.room_id !== undefined && raw.state_key === undefined
        ? client.getRoom?.(raw.room_id)?.findEventById?.(id)
        : undefined
      // Avoid recursive edit mapping and eager decryption. A known timeline event keeps its own metadata.
      const unsigned = withoutReplacement(raw.unsigned)
      const map = mapper && local === undefined ? client.getEventMapper?.({ preventReEmit: true, decrypt: false }) : undefined
      const event = (!redacted && local?.status === null ? local : undefined) ?? (map?.(unsigned === raw.unsigned ? raw : { ...raw, unsigned }) ?? new MatrixEvent({ ...raw }))
      if (guard?.(event) === false) return event
      if (event === local || id === undefined || !raw.room_id || !event.isEncrypted() || event.isRedacted()) {
        await client.decryptEventIfNeeded(event).catch(() => undefined)
        return event
      }

      const check = (): void => {
        if (pending.get(id)?.event !== event) return
        if (event.isRedacted() || !event.isDecryptionFailure() || discarded.has(event.decryptionFailureReason)) {
          evict(id)
        } else {
          event.once(MatrixEventEvent.Decrypted, check)
        }
      }
      // Reserve before starting decryption, including when the SDK can complete synchronously.
      const done = Promise.resolve()
        .then(() => client.decryptEventIfNeeded(event))
        .catch(() => undefined)
        .then(() => {
          check()
          return event
        })
      pending.set(id, { event, check, done })
      return done
    },
  }
}

export async function fetchedEdit(fetched: FetchedEvents, raw: Raw): Promise<MatrixEvent | undefined> {
  const bundled = raw.unsigned?.['m.relations']?.[RelationType.Replace] as Raw | undefined
  if (!bundled?.content) return undefined
  const edit = await fetched.settle({ ...bundled, room_id: bundled.room_id ?? raw.room_id })
  return edit.getSender() === bundled.sender ? edit : undefined
}

export async function fetchedRow(fetched: FetchedEvents, raw: Raw, mapper = false) {
  const [ev, edit] = await Promise.all([fetched.settle(raw, { mapper }), fetchedEdit(fetched, raw)])
  return { ev, raw, edit }
}

export function eligibleReplacement(event: MatrixEvent, edit: MatrixEvent | undefined): edit is MatrixEvent {
  return edit !== undefined && !event.isRedacted() && !edit.isRedacted() && !edit.isDecryptionFailure()
    && (!edit.isEncrypted() || edit.getClearContent() !== null) && editAppliesTo(edit.getSender(), event.getSender())
}

export function withFreshReplacement<T>(event: MatrixEvent, raw: Raw, edit: MatrixEvent | undefined, project: () => T): T {
  const unsigned = event.getUnsigned()
  const eligible = eligibleReplacement(event, edit)
  if (event.replacingEvent() !== null) event.makeReplaced()
  // Only an eligible bundle may contribute the edit date.
  event.setUnsigned((eligible ? raw.unsigned : withoutReplacement(raw.unsigned)) ?? {})
  try {
    if (eligible) event.makeReplaced(edit)
    return project()
  } finally {
    if (eligible) event.makeReplaced()
    event.setUnsigned(unsigned)
  }
}
