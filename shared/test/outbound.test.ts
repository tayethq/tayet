import { describe, it, expect } from 'vitest'
import {
  buildApprovalAnswerContent,
  buildApprovalContent,
  buildApprovalEditContent,
  buildAttachmentContent,
  buildCardContent,
  buildCardEditContent,
  buildCommandsEditContent,
  buildEditContent,
  buildPanelEditContent,
  buildReactionContent,
  buildTextContent,
} from '../src/internal'
import type { CardBlock, RichDoc, UserId } from '../src'

// The outbound builders (S-a2), called directly. Same literals as the client's
// test/outbound-content-shape.test.ts, which pins what the gateway puts on the wire through these
// builders: JSON.stringify, key order included.

const BOB = '@bob:tayet.local' as unknown as UserId
const ROOT_ID = '$root:tayet.local'
const TARGET_ID = '$target:tayet.local'
const MXC = 'mxc://tayet.local/upload'
const RICH: RichDoc = [{ t: 'p', children: [{ t: 'strong', children: [{ t: 'text', text: 'hi' }] }] }]
const ENVELOPE = {
  v: 'v2',
  key: { kty: 'oct', key_ops: ['encrypt', 'decrypt'], alg: 'A256CTR', k: 'test-key', ext: true },
  iv: 'test-iv',
  hashes: { sha256: 'test-sha' },
}

const wire = (content: unknown): string => JSON.stringify(content)

it.each([
  ['text', () => buildEditContent('Updated', undefined, TARGET_ID)],
  ['card', () => buildCardEditContent('Updated', [], TARGET_ID)],
  ['approval', () => buildApprovalEditContent('Updated', undefined, [{ id: 'ok', label: 'OK' }], true, TARGET_ID)],
  ['panel', () => buildPanelEditContent({ text: 'Updated' }, TARGET_ID)],
  ['commands', () => buildCommandsEditContent({ commands: [{ name: 'ship', description: 'Updated' }] }, TARGET_ID)],
] as const)('%s edits declare an empty notification set only at the top level', (_kind, build) => {
  const content = build()
  expect(content).toHaveProperty(['m.mentions'], {})
  expect(content['m.new_content']).not.toHaveProperty(['m.mentions'])
})

describe('buildTextContent', () => {
  it('plain text: msgtype + body only', () => {
    expect(wire(buildTextContent('hello'))).toBe('{"msgtype":"m.text","body":"hello"}')
  })

  it('rich text without relation', () => {
    expect(wire(buildTextContent('hi', RICH))).toBe(
      '{"msgtype":"m.text","body":"hi","format":"org.matrix.custom.html","formatted_body":"<p><strong>hi</strong></p>"}',
    )
  })

  it('mention without relation', () => {
    expect(wire(buildTextContent('hey Bob', undefined, [BOB]))).toBe(
      '{"msgtype":"m.text","body":"hey Bob","m.mentions":{"user_ids":["@bob:tayet.local"]}}',
    )
  })

  it('mention + thread', () => {
    expect(wire(buildTextContent('hey Bob', undefined, [BOB], { thread: ROOT_ID }))).toBe(
      '{"msgtype":"m.text","body":"hey Bob","m.mentions":{"user_ids":["@bob:tayet.local"]},' +
        '"m.relates_to":{"rel_type":"m.thread","event_id":"$root:tayet.local"}}',
    )
  })

  it('mention + reply', () => {
    expect(wire(buildTextContent('hey Bob', undefined, [BOB], { replyTo: TARGET_ID }))).toBe(
      '{"msgtype":"m.text","body":"hey Bob","m.mentions":{"user_ids":["@bob:tayet.local"]},' +
        '"m.relates_to":{"m.in_reply_to":{"event_id":"$target:tayet.local"}}}',
    )
  })

  it('an empty mentions list omits m.mentions', () => {
    expect(wire(buildTextContent('hello', undefined, []))).toBe('{"msgtype":"m.text","body":"hello"}')
  })

  it('thread (plain text)', () => {
    expect(wire(buildTextContent('in thread', undefined, undefined, { thread: ROOT_ID }))).toBe(
      '{"msgtype":"m.text","body":"in thread","m.relates_to":{"rel_type":"m.thread","event_id":"$root:tayet.local"}}',
    )
  })

  it('thread (rich text): the rich fragment precedes the relation', () => {
    expect(wire(buildTextContent('hi', RICH, undefined, { thread: ROOT_ID }))).toBe(
      '{"msgtype":"m.text","body":"hi","format":"org.matrix.custom.html","formatted_body":"<p><strong>hi</strong></p>",' +
        '"m.relates_to":{"rel_type":"m.thread","event_id":"$root:tayet.local"}}',
    )
  })

  it('reply: exact envelope', () => {
    expect(wire(buildTextContent('a reply', undefined, undefined, { replyTo: TARGET_ID }))).toBe(
      '{"msgtype":"m.text","body":"a reply","m.relates_to":{"m.in_reply_to":{"event_id":"$target:tayet.local"}}}',
    )
  })
})

describe('buildAttachmentContent', () => {
  it('in clear', () => {
    expect(wire(buildAttachmentContent('m.image', 'a.png', 'image/png', 3, { url: MXC }))).toBe(
      '{"msgtype":"m.image","body":"a.png","url":"mxc://tayet.local/upload","info":{"mimetype":"image/png","size":3}}',
    )
  })

  it('in clear, non-image, in a thread: relation last', () => {
    expect(wire(buildAttachmentContent('m.file', 'notes.pdf', 'application/pdf', 4, { url: MXC }, ROOT_ID))).toBe(
      '{"msgtype":"m.file","body":"notes.pdf","url":"mxc://tayet.local/upload","info":{"mimetype":"application/pdf","size":4},' +
        '"m.relates_to":{"rel_type":"m.thread","event_id":"$root:tayet.local"}}',
    )
  })

  it('encrypted: file (envelope + url) instead of url', () => {
    expect(wire(buildAttachmentContent('m.image', 'a.png', 'image/png', 3, { encrypted: ENVELOPE, url: MXC }))).toBe(
      '{"msgtype":"m.image","body":"a.png","file":{"v":"v2","key":{"kty":"oct","key_ops":["encrypt","decrypt"],' +
        '"alg":"A256CTR","k":"test-key","ext":true},"iv":"test-iv","hashes":{"sha256":"test-sha"},' +
        '"url":"mxc://tayet.local/upload"},"info":{"mimetype":"image/png","size":3}}',
    )
  })

  it('encrypted, in a thread: relation last', () => {
    expect(
      wire(buildAttachmentContent('m.image', 'a.png', 'image/png', 3, { encrypted: ENVELOPE, url: MXC }, ROOT_ID)),
    ).toBe(
      '{"msgtype":"m.image","body":"a.png","file":{"v":"v2","key":{"kty":"oct","key_ops":["encrypt","decrypt"],' +
        '"alg":"A256CTR","k":"test-key","ext":true},"iv":"test-iv","hashes":{"sha256":"test-sha"},' +
        '"url":"mxc://tayet.local/upload"},"info":{"mimetype":"image/png","size":3},' +
        '"m.relates_to":{"rel_type":"m.thread","event_id":"$root:tayet.local"}}',
    )
  })
})

describe('buildEditContent', () => {
  it('plain: "* " body, m.new_content, m.replace', () => {
    expect(wire(buildEditContent('after', undefined, TARGET_ID))).toBe(
      '{"msgtype":"m.text","body":"* after","m.new_content":{"msgtype":"m.text","body":"after"},' +
        '"m.relates_to":{"rel_type":"m.replace","event_id":"$target:tayet.local"},"m.mentions":{}}',
    )
  })

  it('rich: the formatted body lives only inside m.new_content', () => {
    expect(wire(buildEditContent('hi', RICH, TARGET_ID))).toBe(
      '{"msgtype":"m.text","body":"* hi","m.new_content":{"msgtype":"m.text","body":"hi","format":"org.matrix.custom.html",' +
        '"formatted_body":"<p><strong>hi</strong></p>"},"m.relates_to":{"rel_type":"m.replace","event_id":"$target:tayet.local"},"m.mentions":{}}',
    )
  })
})

describe('buildReactionContent', () => {
  it('m.annotation relation keyed by the emoji', () => {
    expect(wire(buildReactionContent(TARGET_ID, '👍'))).toBe(
      '{"m.relates_to":{"rel_type":"m.annotation","event_id":"$target:tayet.local","key":"👍"}}',
    )
  })
})

describe('buildApprovalAnswerContent (ADR-091, A3-2)', () => {
  it('answer type, the label as fallback body, the option block, the relation to the card last', () => {
    expect(wire(buildApprovalAnswerContent(TARGET_ID, 'approve', 'Aprovar'))).toBe(
      '{"msgtype":"io.tayet.approval.response","body":"Aprovar","io.tayet.approval.response":{"option":"approve"},"m.relates_to":{"rel_type":"io.tayet.response","event_id":"$target:tayet.local"}}',
    )
  })

  it('round-trips through the reading side: the option the answer names, the card it answers', async () => {
    const { responseOption } = await import('../src/internal')
    const content = buildApprovalAnswerContent(TARGET_ID, 'reject', 'Rejeitar') as Record<string, unknown>
    expect(responseOption(content)).toBe('reject')
    expect(content['m.relates_to']).toEqual({ rel_type: 'io.tayet.response', event_id: TARGET_ID })
  })
})

describe('buildApprovalContent / buildApprovalEditContent (ADR-091, A3-3)', () => {
  const OPTIONS = [
    { id: 'approve', label: 'Aprovar', style: 'primary' as const },
    { id: 'reject', label: 'Rejeitar' },
  ]

  it('the card: its type, the plain body is ONLY the request, the options block, no relation', () => {
    expect(wire(buildApprovalContent('Publicar a 2.4?', undefined, OPTIONS))).toBe(
      '{"msgtype":"io.tayet.approval","body":"Publicar a 2.4?","io.tayet.approval":{"options":[{"id":"approve","label":"Aprovar","style":"primary"},{"id":"reject","label":"Rejeitar"}]}}',
    )
  })

  it('formatted request in the usual formatted body; mentions; thread relation last', () => {
    expect(wire(buildApprovalContent('hi', RICH, [{ id: 'ok', label: 'OK' }], [BOB], ROOT_ID))).toBe(
      '{"msgtype":"io.tayet.approval","body":"hi","format":"org.matrix.custom.html","formatted_body":"<p><strong>hi</strong></p>","io.tayet.approval":{"options":[{"id":"ok","label":"OK"}]},"m.mentions":{"user_ids":["@bob:tayet.local"]},"m.relates_to":{"rel_type":"m.thread","event_id":"$root:tayet.local"}}',
    )
  })

  it('the edit keeps the type and the block; the close adds the mark; the fallback is starred', () => {
    expect(wire(buildApprovalEditContent('Novo pedido', undefined, OPTIONS, false, TARGET_ID))).toBe(
      '{"msgtype":"io.tayet.approval","body":"* Novo pedido","m.new_content":{"msgtype":"io.tayet.approval","body":"Novo pedido","io.tayet.approval":{"options":[{"id":"approve","label":"Aprovar","style":"primary"},{"id":"reject","label":"Rejeitar"}]}},"m.relates_to":{"rel_type":"m.replace","event_id":"$target:tayet.local"},"m.mentions":{}}',
    )
    const closed = buildApprovalEditContent('Novo pedido', undefined, OPTIONS, true, TARGET_ID)
    expect(closed['m.new_content']['io.tayet.approval']).toEqual({ options: OPTIONS, closed: true })
  })

  it('round-trips through the reading side: the options read back, the close is seen', async () => {
    const { readApprovalOptions, approvalClosed } = await import('../src/internal')
    const card = buildApprovalContent('x', undefined, OPTIONS) as Record<string, unknown>
    expect(readApprovalOptions(card)).toEqual(OPTIONS)
    expect(approvalClosed(card)).toBe(false)
    const edit = buildApprovalEditContent('x', undefined, OPTIONS, true, TARGET_ID)
    expect(approvalClosed(edit['m.new_content'] as Record<string, unknown>)).toBe(true)
  })
})

describe('buildApprovalContent / buildApprovalEditContent with `needed` (ADR-104)', () => {
  const OPTIONS = [
    { id: 'approve', label: 'Aprovar', style: 'primary' as const },
    { id: 'reject', label: 'Rejeitar' },
  ]

  it('without `needed` the card and the edit are byte for byte the ones of a plain card', () => {
    expect(wire(buildApprovalContent('hi', RICH, OPTIONS, [BOB], ROOT_ID, undefined))).toBe(wire(buildApprovalContent('hi', RICH, OPTIONS, [BOB], ROOT_ID)))
    expect(wire(buildApprovalEditContent('x', undefined, OPTIONS, true, TARGET_ID, undefined))).toBe(wire(buildApprovalEditContent('x', undefined, OPTIONS, true, TARGET_ID)))
  })

  it('the card carries `needed` beside the options, in the block', () => {
    expect(wire(buildApprovalContent('Publicar?', undefined, OPTIONS, undefined, undefined, 3))).toBe(
      '{"msgtype":"io.tayet.approval","body":"Publicar?","io.tayet.approval":{"options":[{"id":"approve","label":"Aprovar","style":"primary"},{"id":"reject","label":"Rejeitar"}],"needed":3}}',
    )
  })

  it('the edit and the close carry the original `needed`, and it reads back', async () => {
    const { readApprovalNeeded, approvalClosed } = await import('../src/internal')
    expect(wire(buildApprovalEditContent('Novo', undefined, OPTIONS, false, TARGET_ID, 3))).toBe(
      '{"msgtype":"io.tayet.approval","body":"* Novo","m.new_content":{"msgtype":"io.tayet.approval","body":"Novo","io.tayet.approval":{"options":[{"id":"approve","label":"Aprovar","style":"primary"},{"id":"reject","label":"Rejeitar"}],"needed":3}},"m.relates_to":{"rel_type":"m.replace","event_id":"$target:tayet.local"},"m.mentions":{}}',
    )
    const closed = buildApprovalEditContent('Novo', undefined, OPTIONS, true, TARGET_ID, 3)
    expect(closed['m.new_content']['io.tayet.approval']).toEqual({ options: OPTIONS, needed: 3, closed: true })
    expect(approvalClosed(closed['m.new_content'] as Record<string, unknown>)).toBe(true)
    expect(readApprovalNeeded(buildApprovalContent('x', undefined, OPTIONS, undefined, undefined, 10) as Record<string, unknown>)).toBe(10)
  })
})

describe('voice attachments', () => {
  it.each([
    [{ url: MXC }, '"url":"mxc://tayet.local/upload"'],
    [{ encrypted: ENVELOPE, url: MXC }, '"file":' + JSON.stringify({ ...ENVELOPE, url: MXC })],
  ] as const)('writes duration and voice marker before the thread relation', (media, location) => {
    expect(wire(buildAttachmentContent('m.audio', 'voice.webm', 'audio/webm', 3, media, ROOT_ID, 1234))).toBe(
      '{"msgtype":"m.audio","body":"voice.webm",' + location +
        ',"info":{"mimetype":"audio/webm","size":3,"duration":1234},' +
        '"org.matrix.msc1767.audio":{"duration":1234},"org.matrix.msc3245.voice":{},' +
        '"m.relates_to":{"rel_type":"m.thread","event_id":"$root:tayet.local"}}',
    )
  })
})

describe('mention marker key order', () => {
  const command = { name: 'deploy', agent: BOB }
  const mark = [{ group: '01234567-abcd-4321-8abc-000000000001', handle: 'backend' }]
  it.each([undefined, { thread: ROOT_ID }, { replyTo: TARGET_ID }])('writes the mark before mentions with relation %j', (relation) => {
    const content = buildTextContent('/deploy @backend', undefined, [BOB], relation, command, mark)
    expect(Object.keys(content)).toEqual([
      'msgtype', 'body', 'io.tayet.command', 'io.tayet.mentions', 'm.mentions',
      ...(relation ? ['m.relates_to'] : []),
    ])
    expect(content).toHaveProperty(['io.tayet.mentions'], mark)
    expect(buildTextContent('hello', undefined, undefined, relation, undefined, [])).toHaveProperty(['io.tayet.mentions'], [])
  })
})

describe('card contents', () => {
  const blocks: CardBlock[] = [{ kind: 'section', text: { text: '@Bob', rich: [{ t: 'p', children: [{ t: 'mention', ref: 0, label: 'Bob' }] }] } }]
  const options = [{ id: 'ok', label: 'OK' }]
  const mark = [{ user: BOB, label: 'Bob' }]
  const fragment = '"io.tayet.card":{"blocks":[{"type":"section","text":{"text":"@Bob","format":"org.matrix.custom.html","formatted_body":"<p>@Bob</p>"}}]}'
  const anchored = fragment.replace('<p>@Bob</p>', '<p><span data-tayet-mention=\\"0\\">@Bob</span></p>')

  it('pins creation key order with and without a mention mark and thread', () => {
    expect(wire(buildCardContent('Fallback', blocks))).toBe('{"msgtype":"io.tayet.card","body":"Fallback",' + fragment + '}')
    expect(wire(buildCardContent('Fallback', blocks, { mark, mentions: [BOB], thread: ROOT_ID }))).toBe(
      '{"msgtype":"io.tayet.card","body":"Fallback",' + anchored + ',' +
      '"io.tayet.mentions":[{"user":"@bob:tayet.local","label":"Bob"}],"m.mentions":{"user_ids":["@bob:tayet.local"]},' +
      '"m.relates_to":{"rel_type":"m.thread","event_id":"$root:tayet.local"}}',
    )
    expect(wire(buildCardContent('Fallback', blocks, { mark: [] }))).toBe(
      '{"msgtype":"io.tayet.card","body":"Fallback",' + fragment + ',"io.tayet.mentions":[]}',
    )
  })

  it('pins edit key order and has no anchored mentions', () => {
    expect(wire(buildCardEditContent('Fallback', blocks, TARGET_ID))).toBe(
      '{"msgtype":"io.tayet.card","body":"* Fallback","m.new_content":{"msgtype":"io.tayet.card","body":"Fallback",' +
      fragment + '},"m.relates_to":{"rel_type":"m.replace","event_id":"$target:tayet.local"},"m.mentions":{}}',
    )
  })

  it.each([false, true])('pins the approval wire with a plain request and closed = %s', (closed) => {
    const block = '"io.tayet.approval":{"options":[{"id":"ok","label":"OK"}],"needed":2,"answerers":["@bob:tayet.local"],"blocks":[{"type":"header","text":"Title"}]'
    const header: CardBlock[] = [{ kind: 'header', text: 'Title' }]
    expect(wire(buildApprovalContent('Fallback', RICH, options, undefined, undefined, 2, [BOB], header))).toBe(
      '{"msgtype":"io.tayet.approval","body":"Fallback",' + block + '}}',
    )
    expect(wire(buildApprovalEditContent('Fallback', RICH, options, closed, TARGET_ID, 2, [BOB], header))).toBe(
      '{"msgtype":"io.tayet.approval","body":"* Fallback","m.new_content":{"msgtype":"io.tayet.approval","body":"Fallback",' +
      block + (closed ? ',"closed":true' : '') + '}},"m.relates_to":{"rel_type":"m.replace","event_id":"$target:tayet.local"},"m.mentions":{}}',
    )
  })
})
