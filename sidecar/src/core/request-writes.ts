// The writes of one approval request, one at a time (core/approvals.ts): an edit, a close and the seal each
// read the request, build their content from what it shows and send it. Two of them mixed would leave the
// request open after its close, or with the blocks of before an edit. Requests do not wait for each other.
//
// The read of a write must also see the write accepted before it, which the sync may not have brought back
// yet: the last accepted content of a request is kept until the server's copy of it (or a newer edit) is read.

// How many requests keep their last accepted content; past it the oldest leaves.
export const ACCEPTED_MAX = 100

export interface AcceptedWrite {
  editId: string
  shown: Record<string, unknown>
  // The server's instant of the edit, once known.
  at?: number
}

// The edit a read of the request applied. `synced`: the server's copy, not the SDK's own of a write in flight.
export interface ReadEdit {
  id: string | undefined
  synced: boolean
  at: number
}

export interface RequestWrites {
  // Runs `task` after the earlier ones of `key` ended, whether they failed or not. A task never runs another
  // one of its own key (it would wait for itself).
  run<T>(key: string, task: () => Promise<T>): Promise<T>
  accept(key: string, write: AcceptedWrite): void
  // What the request shows, given what was read: the last accepted write until the read has caught up with it.
  shownOf(key: string, read: Record<string, unknown>, edit: ReadEdit | undefined): Record<string, unknown>
  sizes(): { lines: number; accepted: number }
}

export function createRequestWrites(max = ACCEPTED_MAX): RequestWrites {
  const lines = new Map<string, Promise<void>>()
  const accepted = new Map<string, AcceptedWrite>()
  return {
    run(key, task) {
      const out = (lines.get(key) ?? Promise.resolve()).then(task)
      const end = out.then(
        () => undefined,
        () => undefined,
      )
      lines.set(key, end)
      void end.then(() => {
        if (lines.get(key) === end) lines.delete(key)
      })
      return out
    },
    accept(key, write) {
      accepted.delete(key)
      accepted.set(key, write)
      const oldest = accepted.keys().next()
      if (accepted.size > max && oldest.done !== true) accepted.delete(oldest.value)
    },
    shownOf(key, read, edit) {
      const last = accepted.get(key)
      if (last === undefined) return read
      if (edit === undefined) return last.shown
      const caughtUp = edit.id === last.editId
      const newer = !caughtUp && edit.synced && last.at !== undefined && edit.at > last.at
      if (edit.synced && (caughtUp || newer)) accepted.delete(key)
      return caughtUp || newer ? read : last.shown
    },
    sizes: () => ({ lines: lines.size, accepted: accepted.size }),
  }
}
