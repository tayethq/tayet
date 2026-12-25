import { useEffect, useRef, useState } from 'react'
import { CHANNEL_CREATE_MAX_MEMBERS, GROUP_MAX_OTHERS } from '@tayet/client'
import { NameInUseError } from '@tayet/client'
import type { NewChannel, Presence, User, UserId } from '@tayet/client'
import { Avatar, Button, Dialog, Field, ScreenHeader, Segmented } from '../primitives'
import { AgentAvatar, agentColorOf } from './AgentAvatar'
import { PeopleFilter, matchesName } from './PeopleFilter'
import { t, GLYPH } from '../i18n'

// New-conversation dialog (Track U/U3, ADR-029). The first CREATION surface in the UI, mounted at
// workspace level (the sidebar chrome), distinct from the per-channel ChannelManagementPanel. F1
// combined: ONE entry point whose internal segmented selector picks Channel vs Direct message.
//
// Consistency model = await-and-close (the removeMember idiom of U2): each verb's Promise is awaited
// here; on success onClose() (the new room is selected by useChat on its channel.added — seam S1, no
// optimistic insert), on failure an inline error and the dialog STAYS open with what was picked. The
// verbs' Promises are owned here — App/useChat hand them through without a .catch.
//
// Direct-message mode is a multi-select (ADR-094; manifest new-conversation.md §10): one person opens
// the direct message (onOpenDirectMessage), two to GROUP_MAX_OTHERS open the group conversation
// (onOpenGroupConversation, ids in the order they were picked). At the limit the rows not picked are
// disabled and the limit line shows; the session's own agent is offered like a person and counts.
//
// P1 (ADR-007/ADR-008): renders ONLY clean product vocabulary. `mode` is Channel|Direct message — a
// DM is a PATH, never a kind. The channel kind selector offers Public|Private only ('dm' is not a
// creation kind). The pickers render displayName; user.id lives ONLY in the React key + the verbs'
// payload, never on screen.
//
// Composition (ADR-036): the shell + form controls are the component tier's primitives (Dialog,
// Field, Segmented, Button, Avatar). The Dialog owns the scrim/surface/header and the shared focus
// trap. The contact picker, the people chips and the name filter stay compose-specific one-offs (not
// primitives, below the ADR-036 dec. 3 bar); the picker's options compose Avatar.
//
// Narrow window (`narrow`; manifest new-conversation.md §11, PLANO-MOBILE M6): a full screen of the stack in
// place of the Dialog. The ScreenHeader with the ✕ and the title; the focus opens on the ✕ (N1); one button
// in a fixed footer, no "Cancelar"; in channel mode the people are the same list with selection as the
// direct-message mode, without the dashed suggestions; a chip is all one button that removes the person.

type Mode = 'channel' | 'dm'

// The send lock (PLANO-MOBILE M6 N2, T1): while a verb is in flight no path closes the surface, for at most this
// long. Past the cap the paths close again ("Cancelar" on the wide screen too) and the verb keeps running until
// the session's HTTP deadline settles it (issue #421, F2); a late success then adds the conversation to the list
// without taking the selection (F4: each verb gets `wanted`, false once the surface is gone).
export const SUBMIT_LOCK_MS = 10_000
type Kind = NewChannel['kind'] // 'public' | 'private'

export function NewConversationDialog({
  onCreateChannel,
  onOpenDirectMessage,
  onOpenGroupConversation,
  loadKnownContacts,
  onClose,
  initialMode,
  presenceOf,
  narrow = false,
  onLockChange,
}: {
  onCreateChannel: (input: NewChannel, wanted?: () => boolean) => Promise<void>
  onOpenDirectMessage: (user: UserId, wanted?: () => boolean) => Promise<void>
  onOpenGroupConversation: (users: UserId[], wanted?: () => boolean) => Promise<void>
  loadKnownContacts: () => Promise<User[]>
  onClose: () => void
  // Compose intent seeded by the ChannelList "+" (Track U/U3, F3): which mode the dialog opens in.
  // The dialog is remounted per open (Workspace unmounts on close), so this seeds fresh each time.
  initialMode?: Mode
  // Line presence on the picker rows (ADR-056 rollout, §8.4; cluster spec new-conversation.md §7).
  // Synchronous map-first read composed by the Workspace. Optional: absent (bare harness) → the
  // Avatar gets no prop and stays byte-identical (ADR-036 addendum).
  presenceOf?: (user: UserId) => Presence
  narrow?: boolean
  // The lock, for the stack entry of the narrow screen: the system's back is refused while it holds.
  onLockChange?: (locked: boolean) => void
}) {
  const [mode, setMode] = useState<Mode>(initialMode ?? 'channel')

  // Channel-mode fields.
  const [name, setName] = useState('')
  const [kind, setKind] = useState<Kind>('public')
  const [topic, setTopic] = useState('')

  // The known set feeds both modes (new-conversation.md §9 item 7): the DM picker and channel-mode
  // "Adicionar pessoas". Loaded once when the dialog opens.
  const [contacts, setContacts] = useState<User[]>([])
  const [contactsLoading, setContactsLoading] = useState(false)
  const [contactsError, setContactsError] = useState(false)
  // Each mode keeps its own pick: the channel's members and the DM's people never mix.
  const [members, setMembers] = useState<User[]>([])
  const [selected, setSelected] = useState<User[]>([])
  const [filter, setFilter] = useState('')
  const loadedContacts = useRef(false)

  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState<'inUse' | 'failed'>()
  // N2: the lock, its cap and whether the surface is still mounted (a late settle touches nothing then).
  const [locked, setLocked] = useState(false)
  const lockTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const mounted = useRef(true)
  const lockChange = useRef(onLockChange)
  lockChange.current = onLockChange
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      clearTimeout(lockTimer.current)
      lockChange.current?.(false)
    }
  }, [])
  const lock = (on: boolean) => {
    clearTimeout(lockTimer.current)
    lockTimer.current = undefined
    setLocked(on)
    lockChange.current?.(on)
    if (on) lockTimer.current = setTimeout(() => lock(false), SUBMIT_LOCK_MS)
  }
  // Every path that closes from the interface (Esc, the ×, the header's close) goes through here.
  const close = () => {
    if (!locked) onClose()
  }

  const nameRef = useRef<HTMLInputElement>(null)
  const modeRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const initialModeRef = useRef<Mode>(initialMode ?? 'channel')
  const narrowAtOpen = useRef(narrow)

  // a11y: focus enters the dialog on open. Channel mode lands on the name field (its first input);
  // DM mode lands on the first focusable of the mode selector — otherwise focus stays OUTSIDE the
  // dialog's focus trap. Reads refs only, so the effect stays [] (lint-safe) and never re-runs on
  // mode change.
  useEffect(() => {
    // N1 (PLANO-MOBILE M6): on a narrow window the screen opens with the focus on its ✕.
    if (narrowAtOpen.current) {
      closeRef.current?.focus()
    } else if (initialModeRef.current === 'channel') {
      nameRef.current?.focus()
    } else {
      modeRef.current?.querySelector<HTMLElement>('button, [role="radio"], input')?.focus()
    }
  }, [])

  // Contact load on open, once. load/empty/error states mirror the U2 picker; loadKnownContacts is
  // the raw union of visible members (no directory verb).
  useEffect(() => {
    if (loadedContacts.current) return
    loadedContacts.current = true
    setContactsLoading(true)
    setContactsError(false)
    loadKnownContacts()
      .then(setContacts)
      .catch(() => setContactsError(true))
      .finally(() => setContactsLoading(false))
  }, [loadKnownContacts])

  function switchMode(next: Mode) {
    setMode(next)
    setFilter('')
    setSubmitError(undefined)
  }

  // PLANO-CAPACIDADE §8.5 (BG2, BG6): a channel is created with at most CHANNEL_CREATE_MAX_MEMBERS people; past
  // it a new pick is refused (the rows and suggestions are disabled anyway) and the rest are added afterwards.
  function addMember(user: User) {
    setMembers((current) => (current.length >= CHANNEL_CREATE_MAX_MEMBERS ? current : [...current, user]))
  }

  function removeMember(user: User) {
    setMembers((current) => current.filter((member) => member.id !== user.id))
  }

  // Narrow channel mode (§11.1 item 5): a row toggles the person in the channel's members, up to the limit.
  function toggleMember(user: User) {
    if (members.some((member) => member.id === user.id)) removeMember(user)
    else addMember(user)
  }

  // DM mode: a row (or a chip's ✕) toggles; the pick keeps the order of selection. Past the limit a
  // new pick is refused (the rows are disabled anyway).
  function toggleSelected(user: User) {
    setSelected((current) =>
      current.some((u) => u.id === user.id)
        ? current.filter((u) => u.id !== user.id)
        : current.length >= GROUP_MAX_OTHERS
          ? current
          : [...current, user],
    )
    setSubmitError(undefined)
  }

  const matches = matchesName(filter)
  const suggestions = contacts.filter((user) => !members.some((member) => member.id === user.id) && matches(user))
  const rows = contacts.filter(matches)
  const full = selected.length >= GROUP_MAX_OTHERS
  const channelFull = members.length >= CHANNEL_CREATE_MAX_MEMBERS

  const trimmedName = name.trim()
  const canSubmit = !submitting && (mode === 'channel' ? trimmedName.length > 0 : selected.length > 0)

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!canSubmit) return
    setSubmitting(true)
    setSubmitError(undefined)
    lock(true)
    // Closed past the cap, the surface is gone: a late success must not select (F4).
    const wanted = () => mounted.current
    try {
      if (mode === 'channel') {
        const input: NewChannel = { name: trimmedName, kind }
        const trimmedTopic = topic.trim()
        if (trimmedTopic.length > 0) input.topic = trimmedTopic
        if (members.length > 0) input.members = members.map((user) => user.id)
        await onCreateChannel(input, wanted)
      } else if (selected.length === 1) {
        await onOpenDirectMessage(selected[0]!.id, wanted)
      } else {
        await onOpenGroupConversation(selected.map((user) => user.id), wanted)
      }
      // Closed past the cap: nothing to close again, no state to write.
      if (!mounted.current) return
      lock(false)
      onClose() // useChat selects once the room is in the store.
    } catch (error) {
      if (!mounted.current) return
      lock(false)
      setSubmitError(mode === 'channel' && error instanceof NameInUseError ? 'inUse' : 'failed')
      setSubmitting(false)
    }
  }

  const submitLabel =
    mode === 'channel'
      ? submitting
        ? t('newConversation.creating')
        : t('newConversation.createChannel')
      : submitting
        ? t('newConversation.opening')
        : t('newConversation.startConversation')

  const filterField = <PeopleFilter value={filter} onChange={setFilter} />

  // The list with selection (§10.1): the DM mode's, and on a narrow window the channel mode's too (§11.1
  // item 5). `picked` is the mode's pick; `limit` disables the rows not picked (the DM mode at the limit).
  const peopleList = (picked: User[], toggle: (user: User) => void, limit: boolean, labelledBy?: string) =>
    rows.length === 0 ? (
      <p className="compose-dialog__dm-note">{t('people.noResults', { term: filter.trim() })}</p>
    ) : (
      <ul className="compose-dialog__picker-list" aria-labelledby={labelledBy}>
        {rows.map((user) => {
          const on = picked.some((u) => u.id === user.id)
          return (
            <li key={user.id}>
              <button
                type="button"
                className="compose-dialog__picker-option"
                aria-pressed={on}
                disabled={limit && !on}
                onClick={() => toggle(user)}
              >
                {/* Densidade gestão (manifesto new-conversation.md §2/§7 item 1). */}
                {agentColorOf(user) !== undefined ? (
                  <AgentAvatar color={agentColorOf(user)!} size="gestao" />
                ) : (
                  <Avatar size="gestao" label={user.displayName.slice(0, 1)} presence={presenceOf?.(user.id)} />
                )}
                <span className="compose-dialog__option-name">{user.displayName}</span>
                {on && <CheckMark />}
              </button>
            </li>
          )
        })}
      </ul>
    )

  const content = (
    <>
      {/* Mode selector (F1 combined). A DM is a PATH, not a kind (P1). The inert ref wrapper lets the
          open effect focus INTO the dialog when DM mode has no text field to land on. */}
      <div ref={modeRef} className="compose-dialog__mode">
        <Segmented
          ariaLabel={t('newConversation.type')}
          value={mode}
          options={[
            { value: 'channel', label: t('newConversation.channel') },
            { value: 'dm', label: t('newConversation.dm') },
          ]}
          onChange={switchMode}
        />
      </div>

      <form className="compose-dialog__form" onSubmit={handleSubmit}>
        <div className={mode === 'dm' ? 'compose-dialog__fields compose-dialog__fields--dm' : 'compose-dialog__fields'}>
          {mode === 'channel' ? (
            <>
              <Field label={t('newConversation.name')} htmlFor="compose-name" error={submitError === 'inUse' ? t('names.inUse') : undefined}>
                {({ describedBy, invalid }) => (
                  <div className="compose-dialog__name">
                    <span className="compose-dialog__name-mark" aria-hidden="true">
                      {GLYPH.hash}
                    </span>
                    <input
                      id="compose-name"
                      ref={nameRef}
                      className="compose-dialog__name-input"
                      value={name}
                      aria-invalid={invalid || trimmedName.length === 0}
                      aria-describedby={describedBy}
                      onChange={(e) => {
                        setName(e.target.value)
                        setSubmitError(undefined)
                      }}
                    />
                  </div>
                )}
              </Field>

              <Field
                label={t('newConversation.topic')}
                htmlFor="compose-topic"
                inputProps={{
                  value: topic,
                  placeholder: t('newConversation.topicPlaceholder'),
                  onChange: (e) => {
                    setTopic(e.target.value)
                    setSubmitError(undefined)
                  },
                }}
              />

              {/* Kind selector: Public | Private only — 'dm' is not a creation kind (P1). */}
              <div className="compose-dialog__visibility">
                <span className="compose-dialog__visibility-label">{t('newConversation.visibility')}</span>
                <Segmented
                  ariaLabel={t('newConversation.visibilityLabel')}
                  value={kind}
                  options={[
                    { value: 'public', label: t('newConversation.public') },
                    { value: 'private', label: t('newConversation.private') },
                  ]}
                  onChange={setKind}
                />
              </div>

              {/* Adicionar pessoas (§9 items 7 and 10). People are optional: a load failure is muted,
                  not an alert, and the CTA stays live. The filter narrows the suggestions; the chips
                  stay. P1: displayName only; user.id in key + payload. */}
              <div className="compose-dialog__people">
                <span className="compose-dialog__people-label">
                  {t('newConversation.addPeople')}{' '}
                  <span className="compose-dialog__people-hint">
                    {GLYPH.dot} {t('newConversation.addPeopleHint')}
                  </span>
                </span>
                {narrow && members.length > 0 && (
                  // §11.1 item 5: the chips (only with a pick), the filter, the list with selection.
                  <div className="compose-dialog__chips">
                    {members.map((user) => (
                      <PersonChip key={user.id} user={user} onRemove={() => removeMember(user)} whole />
                    ))}
                  </div>
                )}
                {filterField}
                {channelFull && (
                  <p className="compose-dialog__limit">
                    {t('newConversation.channelLimit', { n: CHANNEL_CREATE_MAX_MEMBERS })}
                  </p>
                )}
                {contactsError ? (
                  <p className="compose-dialog__picker-empty">{t('newConversation.contactsFailed')}</p>
                ) : !contactsLoading && contacts.length === 0 ? (
                  <p className="compose-dialog__picker-empty">{t('newConversation.noContacts')}</p>
                ) : narrow ? (
                  !contactsLoading && peopleList(members, toggleMember, channelFull)
                ) : (
                  <>
                    <div className="compose-dialog__chips">
                      {members.map((user) => (
                        <PersonChip key={user.id} user={user} onRemove={() => removeMember(user)} />
                      ))}
                      {suggestions.map((user) => (
                        <button
                          key={user.id}
                          type="button"
                          className="compose-dialog__suggest"
                          aria-label={t('newConversation.suggestPerson', { name: user.displayName })}
                          disabled={channelFull}
                          onClick={() => addMember(user)}
                        >
                          <span aria-hidden="true">{GLYPH.plus}</span>{' '}
                          {agentColorOf(user) !== undefined && <AgentAvatar color={agentColorOf(user)!} size="gestao" />}
                          {user.displayName}
                        </button>
                      ))}
                    </div>
                    {filter.trim().length > 0 && suggestions.length === 0 && !contactsLoading && (
                      <p className="compose-dialog__no-results">{t('people.noResults', { term: filter.trim() })}</p>
                    )}
                  </>
                )}
              </div>
            </>
          ) : (
            // DM mode (§10.1): the picked people as chips over the filter, then "Sua equipe" with the
            // limit line and the rows. P1: displayName only; user.id in key + payload. The filter is
            // local to the known set — no directory affordance (ADR-029 dec. 3).
            <>
              {selected.length > 0 && (
                <div className="compose-dialog__dm-chips">
                  {selected.map((user) => (
                    <PersonChip key={user.id} user={user} onRemove={() => toggleSelected(user)} whole={narrow} />
                  ))}
                </div>
              )}
              <div className="compose-dialog__dm-filter">{filterField}</div>
              <h3 id="compose-team" className="compose-dialog__team-title">
                {t('newConversation.to')}
              </h3>
              {contactsLoading ? (
                <p className="compose-dialog__dm-note">{t('newConversation.loading')}</p>
              ) : contactsError ? (
                <p className="compose-dialog__error compose-dialog__dm-note" role="alert">
                  {t('newConversation.contactsFailed')}
                </p>
              ) : contacts.length === 0 ? (
                <p className="compose-dialog__dm-note">{t('newConversation.noContacts')}</p>
              ) : (
                <>
                  {full && <p className="compose-dialog__limit">{t('group.limit')}</p>}
                  {peopleList(selected, toggleSelected, full, 'compose-team')}
                </>
              )}
            </>
          )}

          {submitError === 'failed' && (
            <p className="compose-dialog__error" role="alert">
              {t('newConversation.failed')}
            </p>
          )}
        </div>

        <div className={narrow ? 'compose-screen__footer' : 'ui-dialog__footer'}>
          {!narrow && (
            <Button variant="secondary" onClick={close} disabled={locked}>
              {t('newConversation.cancel')}
            </Button>
          )}
          <Button variant="fill" type="submit" disabled={!canSubmit}>
            {submitLabel}
          </Button>
        </div>
      </form>
    </>
  )

  if (narrow)
    return (
      <section
        className="compose-dialog compose-screen"
        aria-label={t('newConversation.title')}
        onKeyDown={(e) => {
          if (e.key !== 'Escape') return
          e.stopPropagation()
          close()
        }}
      >
        <ScreenHeader
          className="compose-screen__header"
          glyph="close"
          onBack={close}
          backDisabled={locked}
          backLabel={t('newConversation.close')}
          backRef={closeRef}
          title={t('newConversation.title')}
        />
        {content}
      </section>
    )
  return (
    <Dialog
      className="compose-dialog"
      title={t('newConversation.title')}
      onClose={close}
      closeLabel={t('newConversation.close')}
      closeDisabled={locked}
    >
      {content}
    </Dialog>
  )
}

// A picked person (§6.1, §10.2): the initial — or, for an agent, the agent avatar at 18 — the name and
// the ✕ that undoes the pick. The same chip in both modes.
// `whole` (narrow window, new-conversation.md §11.1 item 8): the whole chip is the button that removes, and
// the ✕ is decorative.
function PersonChip({ user, onRemove, whole = false }: { user: User; onRemove: () => void; whole?: boolean }) {
  const agent = agentColorOf(user)
  const removeLabel = t('newConversation.removePerson', { name: user.displayName })
  const inner = (
    <>
      {agent !== undefined ? (
        // ADR-086: an agent's chip carries the agent avatar in place of the initial.
        <AgentAvatar color={agent} size="gestao" />
      ) : (
        <span className="compose-dialog__chip-mark" aria-hidden="true">
          {user.displayName.slice(0, 1)}
        </span>
      )}
      {user.displayName}
    </>
  )
  if (whole)
    return (
      <button type="button" className="compose-dialog__chip" aria-label={removeLabel} onClick={onRemove}>
        {inner}
        <span className="compose-dialog__chip-remove" aria-hidden="true">
          {GLYPH.clear}
        </span>
      </button>
    )
  return (
    <span className="compose-dialog__chip">
      {inner}
      <button type="button" className="compose-dialog__chip-remove" aria-label={removeLabel} onClick={onRemove}>
        {GLYPH.clear}
      </button>
    </span>
  )
}


// The selected row's check (§10.2): 14, accent, aria-hidden — the state is the row's aria-pressed.
function CheckMark() {
  return (
    <svg
      className="compose-dialog__check"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3.5 8.5l3 3 6-7" />
    </svg>
  )
}
