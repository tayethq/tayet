import { Fragment, type ReactNode } from 'react'
import { splitLinks } from '@tayet/client'

export function MessageLink({ href, children }: { href: string; children: ReactNode }) {
  return <a className="message-link" href={href} target="_blank" rel="noopener noreferrer nofollow">{children}</a>
}

export function LinkedText({ text }: { text: string }) {
  return splitLinks(text).map((piece, i) => piece.href
    ? <MessageLink key={i} href={piece.href}>{piece.text}</MessageLink>
    : <Fragment key={i}>{piece.text}</Fragment>)
}
