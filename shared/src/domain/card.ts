import type { RichDoc } from './rich'

export interface CardText {
  text: string
  rich?: RichDoc
}

export type CardInnerBlock =
  | { kind: 'header'; text: string; level?: 1 | 2 | 3 | 4 }
  | { kind: 'section'; text?: CardText; fields?: CardText[] }
  | { kind: 'context'; items: ({ kind: 'text' } & CardText | { kind: 'image'; alt: string })[] }

export interface CardTask {
  id: string
  title: string
  status: 'pending' | 'running' | 'done' | 'error'
  details?: CardText
  output?: CardText
}

export type CardBlock =
  | CardInnerBlock
  | { kind: 'alert'; text: string; level: 'default' | 'info' | 'warning' | 'error' | 'success' }
  | { kind: 'container'; title: string; subtitle?: string; collapsible: boolean; collapsed: boolean; blocks: CardInnerBlock[] }
  | { kind: 'task'; task: CardTask }
  | { kind: 'plan'; title: string; tasks: CardTask[] }
