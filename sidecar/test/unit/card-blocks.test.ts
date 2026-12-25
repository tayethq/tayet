import { describe, expect, it } from 'vitest'
import { cardBlocksOf, cardBlocksView } from '../../src/core/card-blocks'

describe('card blocks at the API', () => {
  it('round-trips all types, including nested blocks and task statuses', () => {
    const elements = [{ type: 'text', text: 'Notes' }, { type: 'image', alt_text: 'Diagram' }]
    const tasks = [
      { task_id: 'a', title: 'Test', status: 'in_progress', details: 'Running', output: 'Started' },
      { task_id: 'b', title: 'Ship', status: 'complete' },
      { task_id: 'c', title: 'Review', status: 'pending' },
      { task_id: 'd', title: 'Check', status: 'error' },
    ]
    const raw = [
      { type: 'header', text: 'Build' },
      { type: 'section', text: 'Result', fields: ['Time'] },
      { type: 'context', elements },
      { type: 'alert', text: 'Check' },
      { type: 'container', title: 'Logs', subtitle: 'Today', is_collapsible: true, default_collapsed: true,
        child_blocks: [{ type: 'header', text: 'Summary', level: 2 }, { type: 'context', elements }] },
      { type: 'container', title: 'More', is_collapsible: false, default_collapsed: false, child_blocks: [{ type: 'section', text: 'More' }] },
      { type: 'task_card', ...tasks[0] },
      { type: 'plan', title: 'Release', tasks },
    ]
    const result = cardBlocksOf(raw, false)
    if ('problem' in result) throw new Error(JSON.stringify(result.problem))
    const first = { ...tasks[0], details: { text: 'Running' }, output: { text: 'Started' } }
    expect(cardBlocksView(result.blocks)).toEqual([
      raw[0], { type: 'section', text: { text: 'Result' }, fields: [{ text: 'Time' }] }, raw[2],
      { ...raw[3], level: 'default' }, raw[4],
      { type: 'container', title: 'More', child_blocks: [{ type: 'section', text: { text: 'More' } }] },
      { type: 'task_card', ...first }, { type: 'plan', title: 'Release', tasks: [first, ...tasks.slice(1)] },
    ])
  })

  it.each([true, false])('keeps raw text with markdown=%s and projects rich only when enabled', (markdown) => {
    const result = cardBlocksOf([{ type: 'section', text: '**Build**' }], markdown)
    if ('problem' in result) throw new Error(JSON.stringify(result.problem))
    expect(cardBlocksView(result.blocks)).toEqual([{ type: 'section', text: {
      text: '**Build**',
      ...(markdown && { rich: [{ t: 'p', children: [{ t: 'strong', children: [{ t: 'text', text: 'Build' }] }] }] }),
    } }])
  })

  const bad = { text: 'Build', format: 'org.matrix.custom.html', formatted_body: '<b>Build</b>' }
  const task = { task_id: 'a', title: 'Build', status: 'pending' }
  it.each([
    [{ type: 'section', text: bad }, 'text'],
    [{ type: 'section', fields: ['Good', bad] }, 'fields[1]'],
    [{ type: 'task_card', ...task, details: bad }, 'details'],
    [{ type: 'task_card', ...task, output: bad }, 'output'],
    [{ type: 'plan', title: 'Plan', tasks: [{ ...task, output: bad }] }, 'tasks[0].output'],
    [{ type: 'container', title: 'Build', child_blocks: [{ type: 'section', text: 42 }] }, 'child_blocks[0].text'],
    [{ type: 'context', elements: [{ type: 'text', text: 42 }] }, 'elements[0].text'],
    [{ type: 'context', elements: [{ type: 'text', ...bad }] }, 'elements[0]'],
    [{ type: 'context', elements: [{ type: 'text', text: 'Build', secret: true }] }, 'elements[0]'],
  ])('returns the API path for %j', (block, path) => {
    expect(cardBlocksOf([block], true)).toEqual({ problem: { code: 'invalid', path: 'blocks[0].' + path } })
  })

  it('projects person and group mention nodes as text', () => {
    expect(cardBlocksView([{ kind: 'section', text: { text: 'People', rich: [{ t: 'p', children: [
      { t: 'mention', ref: 0, label: 'Alice' }, { t: 'mention', group: 'g' as never, handle: 'team' },
    ] }] } }])).toEqual([{ type: 'section', text: { text: 'People', rich: [{ t: 'p', children: [
      { t: 'text', text: '@Alice' }, { t: 'text', text: '@team' },
    ] }] } }])
  })
})
