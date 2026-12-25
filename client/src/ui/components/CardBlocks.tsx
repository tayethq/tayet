import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { CardBlock, CardInnerBlock, CardText } from '@tayet/client'
import {
  canOpen, containerSignature, drawsInner, fieldParts, isOpen, listOpen, planCount, planCounts, shortSteps, stepOpen,
  syncChoices, syncList, type CardTask, type CardView, type ContainerChoices, type ListChoices, type Step, type StepChoices,
} from '../card-view'
import { CardToggleContext, revealInScroller } from '../card-interaction'
import { Chevron } from '../icons'
import { t } from '../i18n'
import { LinkedText } from './LinkedText'
import { RichInlineText, RichText, type MentionRenderer } from './RichText'

type BlocksProps = { view: CardView; blocks: CardBlock[]; mention?: MentionRenderer }
const headings = ['h4', 'h5', 'h6', 'h6'] as const

function useQuietAfterMount(active = true) {
  const [mounted, setMounted] = useState(false)
  useEffect(() => {
    if (active) setMounted(true)
  }, [active])
  return mounted ? 'off' as const : undefined
}

function BlockText({ value, mention }: { value: CardText; mention?: MentionRenderer }) {
  return value.rich ? <RichText doc={value.rich} mention={mention} /> : <LinkedText text={value.text} />
}

function InnerBlock({ block, mention }: { block: CardInnerBlock; mention?: MentionRenderer }) {
  switch (block.kind) {
    case 'header': {
      const Heading = headings[(block.level ?? 1) - 1]!
      return <Heading className="card__heading"><LinkedText text={block.text} /></Heading>
    }
    case 'section':
      return (
        <>
          {block.text && <div className="card__text"><BlockText value={block.text} mention={mention} /></div>}
          {!!block.fields?.length && <div className="card__fields">
            {block.fields.map((field, index) => {
              const parts = fieldParts(field)
              return <div key={index}>
                {parts ? <>
                  <span className="card__field-name"><RichInlineText nodes={parts.name} mention={mention} /></span>
                  <RichText doc={parts.value} mention={mention} />
                </> : <BlockText value={field} mention={mention} />}
              </div>
            })}
          </div>}
        </>
      )
    case 'context':
      return <div className="card__context">
        {block.items.map((item, index) => item.kind === 'image'
          ? <span key={index}>{item.alt}</span>
          : <div key={index}><BlockText value={item} mention={mention} /></div>)}
      </div>
  }
}

type Alert = Extract<CardBlock, { kind: 'alert' }>
const alertPaths = {
  info: ['M12 11v5.5', 'M12 7.5h.01'],
  success: ['M8 12.3l2.7 2.7 5.3-5.8'],
  warning: ['M12 3.8L21.2 20H2.8z', 'M12 10v4.5', 'M12 17.3h.01'],
  error: ['M8.3 3h7.4L21 8.3v7.4L15.7 21H8.3L3 15.7V8.3z', 'M12 7.5v5.5', 'M12 16.3h.01'],
}

function CardAlert({ level, text }: Alert) {
  return (
    <div className={`card__alert card__alert--${level}`} role="note">
      {level !== 'default' && (
        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none"
          stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
          {(level === 'info' || level === 'success') && <circle cx="12" cy="12" r="9" />}
          {alertPaths[level].map((path) => <path key={path} d={path} />)}
        </svg>
      )}
      <span>
        {level !== 'default' && <span className="card__hidden">{t(`card.${level}`)}{' '}</span>}
        <LinkedText text={text} />
      </span>
    </div>
  )
}

const stepNames = { done: 'card.stepDone', running: 'card.stepRunning', error: 'card.stepError', pending: 'card.stepPending' } as const
const stepPaths: Record<CardTask['status'], string[]> = {
  done: alertPaths.success, running: ['M12 7v5l3 2'], error: alertPaths.error, pending: [],
}

function StepIcon({ status }: { status: CardTask['status'] }) {
  return (
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
      {status !== 'error' && <circle cx="12" cy="12" r="9" />}
      {stepPaths[status].map((path) => <path key={path} d={path} />)}
    </svg>
  )
}

// TP1 and TP9: plain text keeps its breaks and links; formatted text keeps its code literal.
function StepContent({ task, mention }: { task: CardTask; mention?: MentionRenderer }) {
  const { details, output } = task
  return <div className="card__step-content">
    {details && (details.rich ? <RichText doc={details.rich} mention={mention} />
      : <div className="card__step-text"><LinkedText text={details.text} /></div>)}
    {output && (output.rich ? <RichText doc={output.rich} mention={mention} />
      : <pre className="rich__pre card__output"><LinkedText text={output.text} /></pre>)}
  </div>
}

type PlanItem = Extract<CardView['items'][number], { kind: 'plan' }>

export function CardBlocks({ view, blocks, mention, approval = false }: BlocksProps & { approval?: boolean }) {
  const signature = containerSignature(blocks)
  const [choices, setChoices] = useState<ContainerChoices>(() => ({ signature, choices: [] }))
  const current = syncChoices(choices, signature)
  if (current !== choices) setChoices(current)
  const plans = planCount(blocks)
  const [lists, setLists] = useState<ListChoices>(() => ({ plans, open: [] }))
  const currentLists = syncList(lists, plans)
  if (currentLists !== lists) setLists(currentLists)
  const [steps, setSteps] = useState<StepChoices>(() => new Map())

  const releaseAnchor = useContext(CardToggleContext)
  const settleAnchor = useRef<(() => void) | undefined>(undefined)
  const reveal = useRef<(() => void) | undefined>(undefined)
  useLayoutEffect(() => {
    reveal.current?.()
    reveal.current = undefined
    settleAnchor.current?.()
    settleAnchor.current = undefined
  }, [choices, steps, lists])
  const live = useQuietAfterMount(approval)

  const step = ({ task, key }: Step) => {
    const open = stepOpen(steps, key, task)
    const line = <>
      <StepIcon status={task.status} />
      <span className="card__step-title">
        <span className="card__hidden">{t(stepNames[task.status])}{' '}</span>{task.title}
      </span>
    </>
    const className = `card__step-line card__step-line--${task.status}`
    return <li key={key} className="card__step">
      {canOpen(task) ? (
        <button type="button" className={className} aria-expanded={open}
          onClick={(event) => {
            settleAnchor.current = releaseAnchor?.(event.currentTarget)
            setSteps(new Map(steps).set(key, { open: !open, status: task.status }))
          }}>
          {line}<Chevron />
        </button>
      ) : <div className={className}>{line}</div>}
      {open && <StepContent task={task} mention={mention} />}
    </li>
  }

  const plan = (item: PlanItem, index: number) => {
    const { done, total } = planCounts(item.steps.map(({ task }) => task))
    const all = listOpen(currentLists, plans, item.position, total)
    const short = shortSteps(item.steps)
    const shown = all ? item.steps : short.steps
    return <div className="card__plan" key={index}>
      <div className="card__plan-head">
        <h4 className="card__plan-title">{item.title}</h4>
        {total > 0 && <span className="card__plan-count">
          <span aria-hidden="true">{t('card.planCount', { done, total })}</span>
          <span className="card__hidden">{t('card.planCountSpoken', { done, total })}</span>
        </span>}
      </div>
      {total > 0 && <div className="card__plan-bar" aria-hidden="true">
        {item.steps.map(({ task, key }) => <span key={key} className={`card__plan-segment card__plan-segment--${task.status}`} />)}
      </div>}
      {shown.length > 0 && <ul className="card__steps">{shown.map(step)}</ul>}
      {short.more && <button type="button" className="card__plan-all" aria-expanded={all}
        onClick={(event) => {
          const button = event.currentTarget
          settleAnchor.current = releaseAnchor?.(button)
          if (all) reveal.current = () => revealInScroller(button)
          const next = [...currentLists.open]
          next[item.position] = !all
          setLists({ plans, open: next })
        }}>
        {all ? t('card.planLess') : t('card.planAll', { n: total })}
      </button>}
    </div>
  }

  let position = 0
  const content = (
    <>
      {view.title !== undefined && <h3 className="card__title"><LinkedText text={view.title} /></h3>}
      {view.items.map((item, index) => {
        if (item.kind === 'alert') return <CardAlert key={index} {...item} />
        if (item.kind === 'plan') return plan(item, index)
        if (item.kind === 'tasks') return <ul className="card__steps" key={index}>{item.steps.map(step)}</ul>
        if (item.kind !== 'containers') return <InnerBlock key={index} block={item} mention={mention} />
        return <div className="card__container-list" key={index}>
          {item.blocks.map((block) => {
            const slot = position++
            const open = !block.collapsible || isOpen(current, signature, slot, block.collapsed)
            const label = <span className="card__container-label">
              <span className="card__container-title">{block.title}</span>
              {block.subtitle && <>{' '}<span className="card__container-subtitle">{block.subtitle}</span></>}
            </span>
            const contents = block.blocks.filter(drawsInner)
            return <div className="card__container" key={slot}>
              <h4 className="card__container-heading">
                {block.collapsible ? (
                  <button type="button" className="card__container-line" aria-expanded={open}
                    onClick={(event) => {
                      settleAnchor.current = releaseAnchor?.(event.currentTarget)
                      const next = [...current.choices]
                      next[slot] = !open
                      setChoices({ signature, choices: next })
                    }}>
                    {label}<Chevron />
                  </button>
                ) : <span className="card__container-line">{label}</span>}
              </h4>
              {open && contents.length > 0 && <div className="card__container-content">
                {contents.map((inner, i) => <InnerBlock key={i} block={inner} mention={mention} />)}
              </div>}
            </div>
          })}
        </div>
      })}
    </>
  )
  return approval ? <div className="card__approval-blocks" aria-live={live}>{content}</div> : content
}

export function StructuredCard({ authorName, ...props }: BlocksProps & { authorName: string }) {
  const live = useQuietAfterMount()
  const { title, items } = props.view
  const label = title ?? t(items.length === 1 && items[0]?.kind === 'alert' ? 'card.noticeFrom' : 'card.from', { agent: authorName })
  return <div className="card" role="group" aria-label={label} aria-live={live}>
    <CardBlocks {...props} />
  </div>
}
