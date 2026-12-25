import { describe, it, expect } from 'vitest'
import { copy, fill } from './support/copy'
import {
  APP,
  CONNECTION,
  LIST,
  NEW_CONVERSATION,
  GROUP,
  NOTIFICATIONS,
  MANAGE,
  POSTING,
  TIMELINE,
  MENTION_GROUPS,
  VOICE,
  PLACEHOLDER_TEXTS,
  COMPOSER,
  LINK_DIALOG,
  THREAD,
  SEARCH,
  SESSION,
  ACCOUNT,
  ACCOUNT_PHONE,
  DEVICE_NOTIFICATIONS,
  DATA_EXPORT,
  PROFILE_EDITOR,
  NAMES,
  PROFILE,
  PEOPLE,
  ADMIN,
  ADMIN_AGENTS,
  ADMIN_AGENTS_PAGE,
  ADMIN_GROUPS,
  OWN_AGENTS,
  AGENT_EXIT,
  OWN_AGENT_EDIT,
  OWN_AGENT_NARROW,
  AGENTS,
  APPROVAL,
  CARD,
  AWAITING,
  PANEL,
  COMMANDS,
  FORMS,
  LANGUAGE,
  VIEWER,
} from '../e2e/support/labels'
import { APP_NAME } from '../src/ui/i18n'
import { en } from '../src/ui/i18n/en'

// e2e/support/labels.ts mirrors the catalog (ADR-080 D5). The E2E tier never imports src/ (ADR-060
// D4), so the names stay literal there and this test — which may — pins each one to its catalog value.
// A copy change in the catalog without the same change in labels.ts is red here, before any browser.

describe('e2e labels mirror the catalog (ADR-080 D5)', () => {
  it('names and nickname wait', () => {
    expect(NAMES.inUse).toBe(copy.names.inUse)
    const wait = fill(copy.profile.nicknameTooSoon, { n: 17 })
    expect(NAMES.nicknameTooSoon.exec(wait)?.[1]).toBe('17')
  })

  it('shell, list and search', () => {
    expect(APP).toEqual({ title: APP_NAME, account: copy.shell.account })
    expect(CONNECTION).toEqual({ connecting: copy.shell.connecting, reconnecting: copy.shell.reconnecting, offline: copy.shell.offline })
    expect(LIST.unread(3)).toBe(fill(copy.list.unread.other, { n: 3 }))
    expect(LIST.unread(1)).toBe(fill(copy.list.unread.one, { n: 1 }))
    for (const n of [1, 3]) expect(`cid ${LIST.unread(n)}`).toMatch(LIST.unreadSuffix)
    expect(LIST.mentions(3)).toBe(fill(copy.list.mentions.other, { n: 3 }))
    expect(LIST.mentions(1)).toBe(fill(copy.list.mentions.one, { n: 1 }))
    for (const n of [1, 3]) expect(`cid ${LIST.mentions(n)}`).toMatch(LIST.mentionsSuffix)
    expect(LIST.options('x')).toBe(fill(copy.list.options, { name: 'x' }))
    expect(LIST.sectionOptions('x')).toBe(fill(copy.list.sectionOptions, { name: 'x' }))
    expect(LIST.deleteSectionTitle('x')).toBe(fill(copy.list.deleteSectionTitle, { name: 'x' }))
    expect(LIST.deleteSectionBody(1)).toBe(fill(copy.list.deleteSectionBody.one, { n: 1 }))
    expect(LIST.deleteSectionBody(2)).toBe(fill(copy.list.deleteSectionBody.other, { n: 2 }))
    const { sectionOptions: _options, deleteSectionTitle: _title, deleteSectionBody: _body, ...list } = LIST
    expect({ ...list, unread: undefined, unreadSuffix: undefined, mentions: undefined, mentionsSuffix: undefined, orgChannel: undefined, options: undefined }).toEqual({
      unread: undefined,
      options: undefined,
      unreadSuffix: undefined,
      mentions: undefined,
      mentionsSuffix: undefined,
      orgChannel: undefined, // a channel's name, from the server — not copy
      nav: copy.list.nav,
      channels: copy.list.channels,
      dms: copy.list.dms,
      archived: copy.list.archived,
      newChannel: copy.list.newChannel,
      newDm: copy.list.newDm,
      restore: copy.list.restore,
      restoreFailed: copy.list.restoreFailed,
      enableNotifications: copy.list.enableNotifications,
      privateMark: copy.channel.privateMark,
      mute: copy.list.mute,
      unmute: copy.list.unmute,
      muted: copy.list.muted,
      muteFailed: copy.list.muteFailed,
      unmuteFailed: copy.list.unmuteFailed,
      empty: copy.list.empty,
      unreadSome: copy.list.unreadSome,
      sectionSaveFailed: copy.list.sectionSaveFailed,
      moveTo: copy.list.moveTo,
      moveToMenu: copy.list.moveToMenu,
      defaultSection: copy.list.defaultSection,
      newSection: copy.list.newSection,
      sectionName: copy.list.sectionName,
      sectionNameTaken: copy.list.sectionNameTaken,
      sectionNameTooLong: copy.list.sectionNameTooLong,
      back: copy.list.back,
      renameSection: copy.list.renameSection,
      moveSectionUp: copy.list.moveSectionUp,
      moveSectionDown: copy.list.moveSectionDown,
      deleteSection: copy.list.deleteSection,
      deleteSectionEmpty: copy.list.deleteSectionEmpty,
    })
    expect(SEARCH.nothingFound('x')).toBe(fill(copy.search.nothingFound, { query: 'x' }))
    const { nothingFound: _n, ...search } = SEARCH
    expect(search).toEqual({ field: copy.search.field, hint: copy.search.hint, results: copy.search.region, partial: copy.search.partial })
  })

  it('notifications', () => {
    expect(NOTIFICATIONS.titleInGroup('Ana')).toBe(fill(copy.notifications.titleInGroup, { author: 'Ana' }))
    expect(Object.keys(NOTIFICATIONS)).toEqual(['titleInGroup'])
  })

  it('data export', () => {
    expect(DATA_EXPORT).toEqual({
      entry: copy.dataExport.entry,
      dialog: copy.dataExport.title,
      prepare: copy.dataExport.prepare,
      ready: copy.dataExport.ready,
      readyWithGaps: copy.dataExport.readyWithGaps,
      download: copy.dataExport.download,
      close: copy.dialog.close,
      readmeFirstLine: copy.dataExport.readme.split('\n')[0],
    })
  })

  it('people', () => {
    expect(PEOPLE.remove('Ana')).toBe(fill(copy.people.removeLabel, { name: 'Ana' }))
    expect(PEOPLE.cancelInviteOf('Ana')).toBe(fill(copy.people.cancelInviteTitle, { name: 'Ana' }))
    const { remove: _r, cancelInviteOf: _c, ...people } = PEOPLE
    expect(people).toEqual({
      title: copy.people.title,
      filter: copy.people.filter,
      invite: copy.people.invite,
      kindMember: copy.people.kindMember,
      kindGuest: copy.people.kindGuest,
      pending: copy.people.pending,
      fieldName: copy.people.fieldName,
      fieldEmail: copy.people.fieldEmail,
      fieldKind: copy.people.fieldKind,
      submit: copy.people.submit,
      inviteReady: copy.people.inviteReady,
      copyInstructions: copy.people.copyInstructions,
      removeConfirm: copy.people.remove,
      cancelInvite: copy.people.cancelInvite,
    })
  })

  it('admin: agents (2a-2)', () => {
    expect(ADMIN_AGENTS.transferTitle('Ana')).toBe(fill(copy.admin.transferTitle, { name: 'Ana' }))
    expect(ADMIN_AGENTS.countsOne(2, 'Ana', 1)).toBe(fill(copy.admin.transferCountsOne, { n: 2, name: 'Ana', m: 1 }))
    const { transferTitle: _t, countsOne: _c, ...rest } = ADMIN_AGENTS
    expect(rest).toEqual({
      transfer: copy.admin.transfer,
      transferTo: copy.admin.transferTo,
      transferPeople: copy.admin.transferPeople,
      removeAlong: copy.admin.removeAlong,
      transferAlong: copy.admin.transferAlong,
      removeAndTransfer: copy.admin.removeAndTransfer,
    })
  })

  it('admin: the Agents page and the Operator field (2b-2)', () => {
    expect(ADMIN_AGENTS_PAGE.inConversations(1)).toBe(fill(copy.admin.inConversations.one, { n: 1 }))
    expect(ADMIN_AGENTS_PAGE.inConversations(3)).toBe(fill(copy.admin.inConversations.other, { n: 3 }))
    expect(ADMIN_AGENTS_PAGE.operatorSelf('Ana')).toBe(fill(copy.agent.operatorSelf, { name: 'Ana' }))
    const { inConversations: _i, operatorSelf: _o, ...rest } = ADMIN_AGENTS_PAGE
    expect(rest).toEqual({
      nav: copy.admin.agents,
      policy: copy.admin.policyLabel,
      policyOn: copy.admin.policyOn,
      policyOff: copy.admin.policyOff,
      fieldOperator: copy.agent.fieldOperator,
    })
  })

  it('own agents and the agent exit (2a-3)', () => {
    expect(OWN_AGENTS).toEqual({
      entry: copy.account.agents,
      create: copy.account.agentsCreate,
      createOnComputer: copy.dataExport.desktopOnly,
      creationOff: copy.account.agentsCreationOff,
      needsCredential: copy.account.agentNeedsCredential,
      generate: copy.account.agentGenerate,
      generateOnComputer: copy.account.agentGenerateOnComputer,
      generatedTitle: copy.agent.generatedTitle,
      generatedIntro: copy.agent.generatedIntro,
    })
    expect(AGENT_EXIT.transfer('A', 'P')).toBe(fill(copy.timeline.agentExit.transfer, { agent: 'A', person: 'P' }))
    expect(AGENT_EXIT.transferNoName('A')).toBe(fill(copy.timeline.agentExit.transferNoName, { agent: 'A' }))
    expect(AGENT_EXIT.removal('A')).toBe(fill(copy.timeline.agentExit.removal, { agent: 'A' }))
    expect(AGENT_EXIT.operator('A', 'P')).toBe(fill(copy.timeline.agentExit.operator, { agent: 'A', person: 'P' }))
    expect(AGENT_EXIT.operatorByYou('A')).toBe(fill(copy.timeline.agentExit.operatorByYou, { agent: 'A' }))
  })

  it("the operator's edit (2c-2)", () => {
    expect(OWN_AGENT_EDIT.count(1)).toBe(fill(copy.account.agentConversations.one, { n: 1 }))
    expect(OWN_AGENT_EDIT.count(0)).toBe(fill(copy.account.agentConversations.other, { n: 0 }))
    const { count: _count, ...rest } = OWN_AGENT_EDIT
    expect({ ...rest, takeOutTitle: OWN_AGENT_EDIT.takeOutTitle('A', 'C'), removeTitle: OWN_AGENT_EDIT.removeTitle('A') }).toEqual({
      conversations: copy.agent.conversations,
      takeOut: copy.agent.takeOut,
      takeOutTitle: fill(copy.agent.takeOutTitle, { agent: 'A', conversation: 'C' }),
      takeOutConfirm: copy.agent.takeOutConfirm,
      failed: copy.agent.failed,
      removeAgent: copy.agent.removeAgent,
      removeTitle: fill(copy.agent.removeTitle, { name: 'A' }),
      cancel: copy.agent.cancel,
      empty: copy.agent.conversationsEmpty,
      colorMalva: copy.agent.colors.malva,
    })
  })

  it('the `agente` screen of the narrow window (2c-3)', () => {
    expect(OWN_AGENT_NARROW).toEqual({
      screen: copy.agent.label,
      youOperate: copy.agent.youOperate,
      nameColorCredential: copy.agent.nameColorCredential,
      desktopOnly: copy.dataExport.desktopOnly,
      takeOut: copy.agent.takeOutConfirm,
      removeConfirm: copy.agent.remove,
    })
  })

  it('admin (slice 1c)', () => {
    expect(ADMIN.actionsFor('Ana')).toBe(fill(copy.admin.actionsFor, { name: 'Ana' }))
    expect(ADMIN.promoteTitle('Ana')).toBe(fill(copy.admin.promoteTitle, { name: 'Ana' }))
    expect(ADMIN.self('Ana')).toBe(fill(copy.admin.self, { name: 'Ana' }))
    const { actionsFor: _a, promoteTitle: _p, self: _s, ...admin } = ADMIN
    expect(admin).toEqual({
      entry: copy.admin.entry,
      nav: copy.admin.nav,
      back: copy.admin.back,
      show: copy.admin.show,
      pillAdmins: copy.admin.pillAdmins,
      roleAdmin: copy.admin.roleAdmin,
      withoutAccess: copy.admin.withoutAccess,
      makeAdmin: copy.admin.makeAdmin,
      dropAdmin: copy.admin.dropAdmin,
      removeFromOrg: copy.admin.removeFromOrg,
      onlyAdmin: copy.admin.onlyAdmin,
      demoteSelfTitle: copy.admin.demoteSelfTitle,
      cancel: copy.account.cancel,
      overview: copy.admin.overview,
      peopleAndAgents: copy.admin.peopleAndAgents,
      admins: copy.admin.admins,
      manageInPeople: copy.admin.manageInPeople,
      onlyYou: copy.admin.onlyYou,
      addAdmin: copy.admin.addAdmin,
      pillAll: copy.admin.pillAll,
      pillOrganization: copy.admin.pillOrganization,
      pillGuests: copy.admin.pillGuests,
      pillPending: copy.admin.pillPending,
      pillAgents: copy.admin.pillAgents,
      countOrganization: copy.admin.countOrganization,
      countGuests: copy.admin.countGuests,
      countPending: copy.admin.countPending,
      countAgents: copy.admin.countAgents,
      countSeeListSuffix: fill(copy.admin.countSeeList, { n: 0, label: '' }).replace(/^0 /, ''),
    })
  })

  it('agents', () => {
    expect(AGENTS.operatedBy('Ana')).toBe(fill(copy.agent.operatedBy, { name: 'Ana' }))
    expect(AGENTS.edit('Ana')).toBe(fill(copy.agent.editLabel, { name: 'Ana' }))
    expect(AGENTS.remove('Ana')).toBe(fill(copy.agent.removeLabel, { name: 'Ana' }))
    const { operatedBy: _o, edit: _e, remove: _r, ...agents } = AGENTS
    expect(agents).toEqual({
      editItem: copy.agent.edit,
      removeItem: copy.agent.remove,
      mark: copy.agent.label,
      add: copy.agent.add,
      createTitle: copy.agent.createTitle,
      createdTitle: copy.agent.createdTitle,
      editTitle: copy.agent.editTitle,
      reissuedTitle: copy.agent.reissuedTitle,
      fieldName: copy.agent.fieldName,
      fieldColor: copy.agent.fieldColor,
      create: copy.agent.create,
      save: copy.agent.save,
      done: copy.agent.done,
      reissueCredential: copy.agent.reissueCredential,
      reissue: copy.agent.reissue,
      removeConfirm: copy.agent.remove,
      credentialOnce: copy.agent.credentialOnce,
      copyCredentialOnly: copy.agent.copyCredentialOnly,
      colors: copy.agent.colors,
    })
  })

  it('new conversation and channel management', () => {
    expect(NEW_CONVERSATION.remove('Ana')).toBe(fill(copy.newConversation.removePerson, { name: 'Ana' }))
    expect(GROUP.block(3)).toBe(fill(copy.group.blockLabel.other, { n: 3 }))
    expect(GROUP.people(3)).toBe(fill(copy.group.people.other, { n: 3 }))
    expect({ ...GROUP, block: undefined, people: undefined }).toEqual({
      block: undefined,
      people: undefined,
      details: copy.group.details,
      close: copy.channel.close,
      convert: copy.group.convert,
      convertName: copy.group.convertName,
      leave: copy.group.leave,
    })
    expect({ ...NEW_CONVERSATION, remove: undefined }).toEqual({
      remove: undefined,
      dialog: copy.newConversation.title,
      name: copy.newConversation.name,
      public: copy.newConversation.public,
      private: copy.newConversation.private,
      createChannel: copy.newConversation.createChannel,
      startConversation: copy.newConversation.startConversation,
      cancel: copy.newConversation.cancel,
      failed: copy.newConversation.failed,
      close: copy.newConversation.close,
      dm: copy.newConversation.dm,
    })
    expect(MANAGE.open('#board')).toBe(fill(copy.channel.manageNamed, { name: '#board' }))
    expect(MANAGE.role('Ana')).toBe(fill(copy.channel.roleFor, { name: 'Ana' }))
    expect(MANAGE.remove('Ana')).toBe(fill(copy.channel.removeNamed, { name: 'Ana' }))
    expect(MANAGE.noResults('zz')).toBe(fill(copy.people.noResults, { term: 'zz' }))
    const { open: _o, role: _r, remove: _m, noResults: _n, ...fixed } = MANAGE
    expect(fixed).toEqual({
      addMember: copy.channel.addMember,
      members: copy.channel.members,
      close: copy.channel.closeManage,
      closePicker: copy.channel.close,
      name: copy.channel.name,
      topic: copy.channel.topic,
      saved: copy.channel.saved,
      you: copy.channel.you,
      admin: copy.channel.roleAdmin,
      member: copy.channel.roleMember,
      guest: copy.channel.roleGuest,
      roleRefused: copy.channel.roleFailed,
      awaiting: copy.channel.awaiting,
      confirmRemove: copy.channel.remove,
      leave: copy.channel.leaveTitle,
      confirmLeave: copy.channel.leave,
      archive: copy.channel.archiveTitle,
      confirmArchive: copy.channel.archive,
      details: copy.channel.details,
      openProfile: copy.channel.openProfile,
      roleLabel: copy.channel.role,
      filter: copy.newConversation.filterPeople,
      clearFilter: copy.people.clearFilter,
      noCandidates: copy.channel.noCandidates,
      removeTitle: copy.channel.removeTitle,
      cancel: copy.channel.cancel,
      failed: copy.channel.failed,
    })
  })

  it('the groups page of the Admin', () => {
    const { members, chosen, actionsFor, editTitle, removeMember, deactivateTitle, ...labels } = ADMIN_GROUPS
    expect(labels).toEqual({
      nav: copy.admin.groups,
      subtitle: copy.admin.groupsSubtitle,
      create: copy.admin.groupCreate,
      inactive: copy.admin.groupInactive,
      empty: copy.admin.groupsEmpty,
      edit: copy.admin.groupEdit,
      deactivate: copy.admin.groupDeactivate,
      reactivate: copy.admin.groupReactivate,
      name: copy.admin.groupName,
      handle: copy.admin.groupHandle,
      description: copy.admin.groupDescription,
      membersLabel: copy.admin.groupMembersLabel,
      peoplePlaceholder: copy.admin.groupPeoplePlaceholder,
      people: copy.admin.transferPeople,
      handleTaken: copy.admin.groupHandleTaken,
      nameTooLong: copy.admin.groupNameTooLong,
      saveFailed: copy.admin.groupSaveFailed,
      save: copy.admin.save,
      saving: copy.admin.saving,
      cancel: copy.account.cancel,
      actionFailed: copy.admin.groupActionFailed,
    })
    for (const [n, plural] of [[1, 'one'], [3, 'other']] as const) {
      expect(members(n)).toBe(fill(copy.admin.groupMembers[plural], { n }))
      expect(chosen(n)).toBe(fill(copy.admin.groupChosen[plural], { n }))
    }
    const handle = 'plantao'
    expect(actionsFor(handle)).toBe(fill(copy.admin.groupActionsFor, { handle }))
    expect(editTitle(handle)).toBe(fill(copy.admin.groupEditTitle, { handle }))
    expect(deactivateTitle(handle)).toBe(fill(copy.admin.groupDeactivateTitle, { handle }))
    expect(removeMember('Ana')).toBe(fill(copy.admin.groupRemoveMemberLabel, { name: 'Ana' }))
  })

  it('who can post and the closed composer', () => {
    expect(POSTING).toEqual({
      label: copy.channel.posting,
      everyone: copy.channel.postingEveryone,
      admins: copy.channel.postingAdmins,
      help: copy.channel.postingHelp,
      failed: copy.channel.postingFailed,
      closed: copy.composer.postingClosed,
      closedLabel: copy.composer.postingClosedLabel,
    })
  })

  it('timeline, thread and composer', () => {
    expect(TIMELINE.replies(1)).toBe(fill(copy.timeline.replies.one, { n: 1 }))
    expect(TIMELINE.replies(4)).toBe(fill(copy.timeline.replies.other, { n: 4 }))
    expect(TIMELINE.react('👍')).toBe(fill(copy.timeline.react, { emoji: '👍' }))
    expect(TIMELINE.fileLink('a.pdf')).toBe(fill(copy.timeline.fileDownload, { name: 'a.pdf' }))
    const { replies: _p, react: _e, fileLink: _f, ...fixed } = TIMELINE
    expect(fixed).toEqual({
      log: copy.timeline.messages,
      unsupported: copy.timeline.unsupported,
      dayToday: copy.timeline.dayToday,
      sending: copy.timeline.sending,
      edit: copy.timeline.editMessage,
      edited: copy.timeline.edited,
      delete: copy.timeline.deleteMessage,
      deleteQuestion: copy.timeline.deleteQuestion,
      confirmDelete: copy.timeline.delete,
      reply: copy.timeline.reply,
      replyInThread: copy.timeline.replyInThread,
      reactOpen: copy.timeline.reactOpen,
      mentionsYou: copy.timeline.mentionsYou,
      repliedMessage: copy.timeline.repliedMessage,
      loadOlder: copy.timeline.loadOlder,
      failed: copy.timeline.failed,
      retry: copy.timeline.retry,
      copyText: copy.timeline.copyText,
      copied: copy.timeline.copied,
      actionsSheet: copy.timeline.actionsSheet,
      moreActions: copy.timeline.moreActions,
      cancel: copy.timeline.cancel,
      unreadReplies: copy.timeline.unreadReplies,
    })
    expect(VIEWER.open('a.png')).toBe(fill(copy.viewer.open, { name: 'a.png' }))
    expect(VIEWER.dialog('a.png')).toBe(fill(copy.viewer.label, { name: 'a.png' }))
    const { open: _o, dialog: _d, ...viewer } = VIEWER
    expect(viewer).toEqual({
      actualSize: copy.viewer.actualSize,
      fit: copy.viewer.fit,
      loading: copy.viewer.loading,
      failed: copy.viewer.failed,
      download: copy.viewer.download,
      close: copy.dialog.close,
      downloading: copy.timeline.downloading,
      downloadFailed: copy.timeline.downloadFailed,
    })
    expect(APPROVAL.answered('Ana', '09:05')).toBe(fill(copy.approval.answered, { name: 'Ana', time: '09:05' }))
    expect(APPROVAL.needs(2)).toBe(fill(copy.approval.needs, { n: 2 }))
    expect(APPROVAL.progress(1, 2)).toBe(fill(copy.approval.progress, { k: 1, n: 2 }))
    expect(APPROVAL.whoOne('Ana')).toBe(fill(copy.approval.whoOne, { name: 'Ana' }))
    expect(APPROVAL.whoMany('você e Ana')).toBe(fill(copy.approval.whoMany, { names: 'você e Ana' }))
    expect(APPROVAL.changed('09:28')).toBe(fill(copy.approval.changed, { time: '09:28' }))
    expect(APPROVAL.titled('Publicar?')).toBe(fill(copy.approval.titled, { title: 'Publicar?' }))
    expect(CARD.noticeFrom('Relatório')).toBe(fill(copy.card.noticeFrom, { agent: 'Relatório' }))
    expect(CARD.planCount(9, 19)).toBe(fill(copy.card.planCount, { done: 9, total: 19 }))
    expect(CARD.planCountSpoken(9, 19)).toBe(fill(copy.card.planCountSpoken, { done: 9, total: 19 }))
    expect(CARD.planAll(19)).toBe(fill(copy.card.planAll, { n: 19 }))
    expect([CARD.planLess, CARD.stepDone, CARD.stepRunning, CARD.stepError, CARD.stepPending]).toEqual(
      [copy.card.planLess, copy.card.stepDone, copy.card.stepRunning, copy.card.stepError, copy.card.stepPending])
    const { titled: _t, answered: _a, needs: _nd, progress: _pg, whoOne: _wo, whoMany: _wm, changed: _ch, ...approval } = APPROVAL
    expect(approval).toEqual({ title: copy.approval.title, closed: copy.approval.closed, you: copy.timeline.you, whoSelf: copy.approval.whoSelf })
    expect(AWAITING.title).toBe(copy.awaiting.title)
    expect(AWAITING.summary(1, 'Ana')).toBe(fill(copy.awaiting.summary.one, { n: 1, agents: 'Ana' }))
    expect(AWAITING.summary(2, 'Ana')).toBe(fill(copy.awaiting.summary.other, { n: 2, agents: 'Ana' }))
    expect(AWAITING.inChannel('#obra')).toBe(fill(copy.awaiting.inChannel, { channel: '#obra' }))
    expect(PANEL.section('Ana')).toBe(fill(copy.panel.section, { agent: 'Ana' }))
    expect(PANEL.updatedAt('09:05')).toBe(fill(copy.panel.updatedAt, { time: '09:05' }))
    expect(COMMANDS.popup).toBe(copy.composer.commands)
    expect(COMMANDS.placeholderFor('Ana')).toBe(fill(copy.composer.commandFor, { agent: 'Ana' }))
    expect(COMMANDS.placeholderHintFor('semana', 'Ana')).toBe(fill(copy.composer.commandHintFor, { hint: 'semana', agent: 'Ana' }))
    expect(COMMANDS.lineFor('Ana')).toBe(fill(copy.timeline.commandFor, { agent: 'Ana' }))
    expect(FORMS.noAnswer('Ana')).toBe(fill(copy.form.noAnswer, { agent: 'Ana' }))
    expect(FORMS.upTo(2)).toBe(fill(copy.form.upTo, { n: 2 }))
    expect(FORMS.replied('Ana', '09:05')).toBe(fill(copy.form.replied, { name: 'Ana', time: '09:05' }))
    expect(FORMS.minLength(3)).toBe(fill(copy.form.issue.minLength, { min: 3 }))
    expect(FORMS.between('1', '9')).toBe(fill(copy.form.issue.between, { min: '1', max: '9' }))
    const { noAnswer: _n, upTo: _u, replied: _r, minLength: _m, between: _b, ...forms } = FORMS
    expect(forms).toEqual({
      cancel: copy.form.cancel,
      close: copy.dialog.close,
      optional: copy.field.optional,
      failed: copy.timeline.failed,
      retry: copy.timeline.retry,
      sending: copy.timeline.sending,
      you: copy.timeline.you,
      required: copy.form.issue.required,
      integer: copy.form.issue.integer,
    })
    expect(PLACEHOLDER_TEXTS).toEqual([copy.timeline.awaited, copy.timeline.unavailable])
    expect(THREAD).toEqual({ panel: copy.thread.title, replies: copy.thread.replies, close: copy.thread.close })
    expect(COMPOSER.placeholderFor('x')).toBe(fill(copy.composer.placeholderFor, { name: 'x' }))
    expect({ ...COMPOSER, placeholderFor: undefined }).toEqual({
      editor: copy.composer.field,
      send: copy.composer.send,
      attach: copy.composer.attach,
      recordVoice: copy.composer.voiceRecord,
      formatting: copy.composer.formatting,
      bold: copy.composer.bold,
      italic: copy.composer.italic,
      bulletedList: copy.composer.bulletList,
      link: copy.composer.link,
      mention: copy.composer.mention,
      save: copy.composer.editSave,
      replyingTo: copy.composer.replyingTo,
      cancelReply: copy.composer.cancelReply,
      editing: copy.composer.editing,
      cancelEdit: copy.composer.cancelEdit,
      commands: copy.composer.commands,
    })
    expect(LINK_DIALOG).toEqual({
      dialog: copy.composer.linkInsert,
      text: copy.composer.linkText,
      url: copy.composer.linkUrl,
      insert: copy.composer.linkInsertAction,
      cancel: copy.composer.linkCancel,
      invalid: copy.composer.linkInvalid,
    })
  })

  it('session, account and profile', () => {
    expect(SESSION).toEqual({
      signOut: copy.account.signOut,
      ended: copy.boot.endedTitle,
      signInAgain: copy.boot.signInAgain,
      notices: copy.account.securityNotices,
      newAccess: copy.account.newAccess.one,
      dismiss: copy.account.dismissMine,
      elsewhere: copy.boot.otherTabTitle,
      useHere: copy.boot.useHere,
      takingOver: copy.boot.takingOver,
      takeoverStuck: copy.boot.takeoverStuck,
    })
    expect(ACCOUNT).toEqual({
      dialog: copy.account.title,
      close: copy.dialog.close,
      edit: copy.account.edit,
      accesses: copy.account.accessTitle,
      resetEntry: copy.account.resetTitle,
      reset: copy.account.reset,
      resetPending: copy.account.resetPending,
      resetDone: copy.account.resetDone,
      resetSignInAgain: copy.account.resetSignInAgain,
      resetNotDone: copy.account.resetNotDone,
      resetTryAgain: copy.account.resetTryAgain,
      resetBannerTitle: copy.account.resetBannerTitle,
    })
    expect(DEVICE_NOTIFICATIONS).toEqual({
      title: copy.account.notificationsTitle,
      off: copy.account.notificationsOff,
      on: copy.account.notificationsOn,
    })
    expect(PROFILE_EDITOR).toEqual({
      dialog: copy.profile.editTitle,
      nickname: copy.profile.nickname,
      pronouns: copy.profile.pronouns,
      note: copy.profile.note,
      save: copy.profile.save,
      saved: copy.profile.saved,
      addPhoto: copy.profile.photoAdd,
      changePhoto: copy.profile.photoChange,
      removePhoto: copy.profile.photoRemove,
    })
    expect(PROFILE.open('Ana')).toBe(fill(copy.timeline.viewProfile, { name: 'Ana' }))
    expect(PROFILE.open('Ana')).toBe(fill(copy.channel.viewProfile, { name: 'Ana' }))
    expect(PROFILE.screen('Ana')).toBe(fill(copy.profile.viewLabel, { name: 'Ana' }))
    const { open: _o, screen: _s, ...profile } = PROFILE
    expect(profile).toEqual({
      dialog: copy.profile.viewTitle,
      sendMessage: copy.profile.sendMessage,
      note: copy.profile.note,
      org: copy.profile.org,
      orgName: copy.profile.orgName,
      orgJobTitle: copy.profile.orgJobTitle,
      presenceOnline: copy.profile.presenceOnline,
      presenceOffline: copy.profile.presenceOffline,
    })
  })

  it('account on the narrow window, open on phone and install', () => {
    expect(ACCOUNT_PHONE).toEqual({
      back: copy.dialog.back,
      cancel: copy.account.cancel,
      exportDesktopOnly: copy.dataExport.desktopOnly,
      openOnPhone: copy.account.openOnPhone,
      code: copy.account.openOnPhoneCode,
      installSheet: copy.install.sheetLabel,
      installRow: copy.install.row,
      continueInBrowser: copy.install.continueInBrowser,
      notNow: copy.install.notNow,
    })
  })

  it('language row, in pt-BR and in English', () => {
    expect(LANGUAGE.pt).toEqual({
      control: copy.account.language,
      auto: copy.account.languageAuto,
      portuguese: copy.account.languagePt,
      everywhere: copy.account.languageEverywhere,
    })
    expect(LANGUAGE.en.device(en.account.languageEn)).toBe(fill(en.account.languageDevice, { language: en.account.languageEn }))
    const { device: _d, ...english } = LANGUAGE.en
    expect(english).toEqual({
      signInTitle: en.boot.signInTitle,
      account: en.shell.account,
      close: en.dialog.close,
      control: en.account.language,
      auto: en.account.languageAuto,
      portuguese: en.account.languagePt,
      english: en.account.languageEn,
      signOut: en.account.signOut,
      ended: en.boot.endedTitle,
      signInAgain: en.boot.signInAgain,
      searchField: en.search.field,
      scoped: en.search.scoped,
    })
    expect(en.account.title).toBe(en.shell.account)
  })
})

it('pins the voice player E2E names and failure copy to the catalog', () => {
  expect(VOICE.play).toBe(copy.timeline.voicePlay)
  expect(VOICE.pause).toBe(copy.timeline.voicePause)
  expect(VOICE.group('0:03')).toBe(fill(copy.timeline.voiceGroup, { duration: '0:03' }))
  expect(VOICE.position).toBe(copy.timeline.voicePosition)
  for (const speed of ['1×', '1,5×', '2×']) {
    expect(VOICE.speed(speed)).toBe(fill(copy.timeline.voiceSpeed, { v: speed }))
  }
  expect(VOICE.failed).toBe(copy.timeline.voiceFailed)
  expect(TIMELINE.retry).toBe(copy.timeline.retry)
})

it('pins the recording E2E names and the English recording catalog', () => {
  expect(VOICE.stop).toBe(copy.composer.voiceStop)
  expect(VOICE.discard).toBe(copy.composer.voiceDiscard)
  expect(VOICE.timer('0:03')).toBe(fill(copy.composer.voiceTimer, { time: '0:03' }))
  expect(VOICE.short).toBe(copy.composer.voiceShort)
  expect(VOICE.denied).toBe(copy.composer.voiceMicError)
  expect(VOICE.filename('webm')).toBe(`${copy.composer.voiceFile}.webm`)
  expect(Object.fromEntries(Object.entries(en.composer).filter(([key]) => key.startsWith('voice')))).toEqual({
    voiceRecord: 'Record voice message',
    voiceStop: 'Stop recording',
    voiceDiscard: 'Discard',
    voiceTimer: 'Recording, {time}',
    voiceMaximum: 'max 5:00',
    voiceLimit: '5-minute limit reached.',
    voiceMicError: "Couldn't use the microphone. Allow access in your browser settings.",
    voiceInterrupted: 'The recording stopped. Try again.',
    voiceShort: 'Recording too short.',
    voiceFile: 'Voice message',
  })
})


it('matches the mention groups browser labels to the catalogue', () => {
  const handle = 'backend'
  for (const n of [1, 3]) {
    const form = n === 1 ? 'one' : 'other'
    expect(MENTION_GROUPS.members(n)).toBe(fill(copy.composer.groupMembers[form], { n }))
    expect(MENTION_GROUPS.members(n)).toBe(fill(copy.timeline.groupMembers[form], { n }))
    expect(MENTION_GROUPS.outside(n, handle)).toBe(fill(copy.composer.groupOutside[form], { n, handle }))
  }
  expect(MENTION_GROUPS.detail(handle)).toBe(fill(copy.timeline.groupLabel, { handle }))
  expect(MENTION_GROUPS.more(2)).toBe(fill(copy.timeline.groupMore, { n: 2 }))
})
