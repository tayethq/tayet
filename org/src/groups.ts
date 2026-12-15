import { randomUUID } from 'node:crypto'
import { keyedMutex } from './agents.ts'
import type { AuditEntry, AuditLog } from './audit.ts'
import { AGENT_LOCALPART, type PeopleAdmin } from './mas-admin.ts'
import { isTombstone, memberKey, ORG_MEMBER_EVENT, recordedKindOf, type Actor, type AsSystem, type PeopleResult } from './people.ts'
import type { NameClaims } from './names.ts'
import type { OrgHomeserver } from './synapse.ts'

const GROUP_EVENT = 'io.tayet.group'
export const MAX_GROUP_BODY_BYTES = 65_536
const MAX_GROUP_CONTENT_BYTES = 60_000
const HANDLE = /^[a-z0-9-]{2,30}$/
// For the validated ASCII handle alphabet, this is the registry's normalization.
const handleKey = (handle: string): string => handle.replace(/-+/g, ' ').trim()

export function isGroupId(id: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)
}

export interface GroupDraft {
  name: string
  handle: string
  description: string | null
  members: string[]
}

interface Group extends GroupDraft {
  active: boolean
}

export interface Groups {
  create(draft: GroupDraft, actor: Actor): Promise<PeopleResult>
  update(id: string, draft: GroupDraft, actor: Actor): Promise<PeopleResult>
  setActive(id: string, active: boolean, actor: Actor): Promise<PeopleResult>
}

function groupOf(content: unknown): Group | null {
  if (content === null || typeof content !== 'object') return null
  const proto: unknown = Object.getPrototypeOf(content)
  if (proto !== Object.prototype && proto !== null) return null
  const keys = ['active', 'description', 'handle', 'members', 'name']
  if (Reflect.ownKeys(content).length !== keys.length || !keys.every((key) => Object.hasOwn(content, key))) return null
  const { name, handle, description, members, active } = content as Record<string, unknown>
  if (typeof name !== 'string' || !name || name !== name.trim() || [...name].length > 40) return null
  if (typeof handle !== 'string' || !HANDLE.test(handle)) return null
  if (description !== null && (
    typeof description !== 'string' || !description || description !== description.trim() || [...description].length > 120
  )) return null
  if (!Array.isArray(members) || members.length === 0) return null
  const groupMembers = Array.from(members as unknown[])
  if (!groupMembers.every((member) => typeof member === 'string')) return null
  if (typeof active !== 'boolean') return null
  return { name, handle, description, members: groupMembers, active }
}

export function createGroups({
  masAdmin, synapse, serverName, asSystem, audit, names, claimsReady, randomId = randomUUID,
}: {
  masAdmin: Pick<PeopleAdmin, 'isAdmin'>
  synapse: OrgHomeserver
  serverName: string
  asSystem: AsSystem
  audit: AuditLog
  names: NameClaims
  claimsReady: () => boolean
  randomId?: () => string
}): Groups {
  const exclusive = keyedMutex()

  async function result(
    entry: Pick<AuditEntry, 'verb' | 'actor' | 'sub' | 'group'>,
    status: number,
    body: Record<string, unknown>,
    outcome: AuditEntry['outcome'],
    reason?: string,
  ): Promise<PeopleResult> {
    await audit.record({ ...entry, outcome, ...(reason === undefined ? {} : { reason }) })
    return { status, body }
  }

  async function save(id: string | undefined, draft: GroupDraft, actor: Actor): Promise<PeopleResult> {
    const entry = {
      sub: actor.sub,
      actor: actor.username,
      verb: id === undefined ? 'org.groups.create' as const : 'org.groups.update' as const,
      ...(id !== undefined && isGroupId(id) ? { group: id } : {}),
    }
    if (!(await masAdmin.isAdmin(actor.username))) return result(entry, 403, { error: 'forbidden' }, 'forbidden')
    return exclusive('org-groups', async () => {
      if (!(await masAdmin.isAdmin(actor.username))) return result(entry, 403, { error: 'forbidden' }, 'forbidden')

      const name = draft.name.trim()
      const handle = draft.handle
      const description = draft.description?.trim() || null
      const members = [...new Set(draft.members)]
      let field: keyof GroupDraft | undefined
      if (!name || [...name].length > 40) field = 'name'
      else if (!HANDLE.test(handle)) field = 'handle'
      else if (description !== null && [...description].length > 120) field = 'description'
      else if (members.length === 0) field = 'members'
      if (field !== undefined) return result(entry, 400, { reason: field }, 'error', field)

      return asSystem(async (token, roomId) => {
        const current = id === undefined ? null : groupOf(await synapse.getState(token, roomId, GROUP_EVENT, id))
        if (id !== undefined && current === null) return result(entry, 404, { error: 'not_found' }, 'not_found')

        const group = id ?? randomId()
        const wanted = handleKey(handle)
        const previous = handleKey(current?.handle ?? '')
        const handleTaken = () => result(entry, 409, { reason: 'handle_taken' }, 'conflict', 'handle_taken')
        const unavailable = () => result(entry, 503, { reason: 'names_unavailable' }, 'error', 'names_unavailable')
        let claimed = false
        if (wanted === '') {
          const groups = await synapse.stateOfType(token, roomId, GROUP_EVENT)
          if (groups.some((event) => event.stateKey !== id && groupOf(event.content)?.handle === handle)) return handleTaken()
          // An in-flight seed must finish indexing the old handle before we retire it.
          if (previous !== '' && !claimsReady()) return unavailable()
        } else if (wanted !== previous) {
          const claim = await names.claimUnique('group', handle, group)
          if (claim === 'in_use') return handleTaken()
          if (claim === 'unavailable') return unavailable()
          claimed = claim === 'claimed'
        }

        let saved = false
        try {
          const [records, joined] = await Promise.all([
            synapse.stateOfType(token, roomId, ORG_MEMBER_EVENT),
            synapse.joinedMembers(token, roomId),
          ])
          const memberRecords = new Map(records.map(({ stateKey, content }) => [stateKey, content]))
          const joinedSet = new Set(joined)
          for (const userId of members) {
            const match = /^@([^:]+):(.+)$/.exec(userId)
            const record = memberRecords.get(memberKey(userId))
            if (match === null || match[2] !== serverName || AGENT_LOCALPART.test(match[1]!) ||
                recordedKindOf(record) !== 'member' || isTombstone(record) || !joinedSet.has(userId)) {
              return await result(entry, 409, { reason: 'not_member', userId }, 'conflict', 'not_member')
            }
          }

          const content: Group = { name, handle, description, members, active: false }
          if (Buffer.byteLength(JSON.stringify(content)) > MAX_GROUP_CONTENT_BYTES) {
            return await result(entry, 413, { reason: 'too_large' }, 'error', 'too_large')
          }
          content.active = current?.active ?? true
          await synapse.putState(token, roomId, GROUP_EVENT, group, content)
          saved = true
        } finally {
          if (claimed && !saved) await names.releaseName(handle, group)
        }
        if (wanted !== '' || previous !== '') await names.releaseOthers(group, handle)
        return result(isGroupId(group) ? { ...entry, group } : entry, 200, { id: group }, id === undefined ? 'created' : 'updated')
      })
    })
  }

  return {
    create: (draft, actor) => save(undefined, draft, actor),
    update: save,
    async setActive(id, active, actor) {
      const entry = {
        sub: actor.sub,
        actor: actor.username,
        verb: 'org.groups.active' as const,
        ...(isGroupId(id) ? { group: id } : {}),
      }
      if (!(await masAdmin.isAdmin(actor.username))) return result(entry, 403, { error: 'forbidden' }, 'forbidden')
      return exclusive('org-groups', async () => {
        if (!(await masAdmin.isAdmin(actor.username))) return result(entry, 403, { error: 'forbidden' }, 'forbidden')
        return asSystem(async (token, roomId) => {
          const groups = await synapse.stateOfType(token, roomId, GROUP_EVENT)
          const current = groupOf(groups.find((event) => event.stateKey === id)?.content)
          if (current === null) return result(entry, 404, { error: 'not_found' }, 'not_found')
          if (current.active === active) return result(entry, 200, { id }, 'unchanged')
          await synapse.putState(token, roomId, GROUP_EVENT, id, { ...current, active })
          return result(entry, 200, { id }, 'updated')
        })
      })
    },
  }
}
