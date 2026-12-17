import { useCallback, useEffect, useState } from 'react'
import type { MouseEvent, PointerEvent } from 'react'
import type { Page } from '../types'

export interface ElementInspection {
  label: string
  selector: string
  tagName: string
  role: string | null
  page: string
  bounds: {
    top: number
    left: number
    width: number
    height: number
  }
}

const pageNames: Record<Page, string> = {
  home: 'Home',
  sessions: 'Sessions',
  settings: 'Settings',
}

function selectorFor(element: HTMLElement): string {
  const segments: string[] = []
  let current: HTMLElement | null = element

  while (current) {
    const node: HTMLElement = current
    const tag = node.tagName.toLowerCase()
    if (node.id) {
      segments.unshift(`${tag}#${CSS.escape(node.id)}`)
      break
    }

    if (node.dataset.debugName) {
      segments.unshift(`${tag}[data-debug-name=${JSON.stringify(node.dataset.debugName)}]`)
      break
    }

    const classes: string = Array.from(node.classList)
      .slice(0, 2)
      .map((className: string) => `.${CSS.escape(className)}`)
      .join('')
    const siblings: Element[] = node.parentElement
      ? Array.from(node.parentElement.children).filter((sibling: Element) => sibling.tagName === node.tagName)
      : []
    const position = siblings.length > 1
      ? `:nth-of-type(${siblings.indexOf(node) + 1})`
      : ''
    segments.unshift(`${tag}${classes}${position}`)

    if (node.classList.contains('app-shell')) break
    current = node.parentElement
  }

  return segments.join(' > ')
}

function inspectTarget(target: Element, page: Page): ElementInspection | null {
  const interactive = target.closest<HTMLElement>(
    'button, a, input, select, textarea, [role="button"], [role="link"]',
  )
  const element = interactive
    ?? target.closest<HTMLElement>('[data-debug-name]')
    ?? target.closest<HTMLElement>('section, aside, header, footer, main')
    ?? target
  if (!(element instanceof HTMLElement)) return null

  const heading = element.querySelector<HTMLElement>(':scope > h1, :scope > h2, :scope > h3')
  const label = element.dataset.debugName
    ?? element.getAttribute('aria-label')
    ?? element.getAttribute('title')
    ?? element.id
    ?? heading?.textContent?.trim()
    ?? `${element.tagName.toLowerCase()}${element.classList[0] ? `.${element.classList[0]}` : ''}`
  const bounds = element.getBoundingClientRect()

  return {
    label,
    selector: selectorFor(element),
    tagName: element.tagName.toLowerCase(),
    role: element.getAttribute('role'),
    page: pageNames[page],
    bounds: {
      top: bounds.top,
      left: bounds.left,
      width: bounds.width,
      height: bounds.height,
    },
  }
}

function sameInspection(left: ElementInspection | null, right: ElementInspection): boolean {
  return left?.selector === right.selector
    && left.bounds.top === right.bounds.top
    && left.bounds.left === right.bounds.left
    && left.bounds.width === right.bounds.width
    && left.bounds.height === right.bounds.height
}

export function useElementPicker(page: Page) {
  const [active, setActive] = useState(false)
  const [hovered, setHovered] = useState<ElementInspection | null>(null)
  const [selected, setSelected] = useState<ElementInspection | null>(null)

  const onPointerMove = useCallback((event: PointerEvent<HTMLElement>) => {
    const target = event.target
    if (!(target instanceof Element) || target.closest('[data-picker-control]')) {
      setHovered(null)
      return
    }

    const next = inspectTarget(target, page)
    if (!next) {
      setHovered(null)
      return
    }
    setHovered((current) => sameInspection(current, next) ? current : next)
  }, [page])

  const onClickCapture = useCallback((event: MouseEvent<HTMLElement>) => {
    if (!active) return
    const target = event.target
    if (!(target instanceof Element) || target.closest('[data-picker-control]')) return

    const inspection = inspectTarget(target, page)
    if (!inspection) return

    event.preventDefault()
    event.stopPropagation()
    setSelected(inspection)
    setHovered(null)
    setActive(false)
  }, [active, page])

  const toggle = useCallback(() => {
    if (active) setHovered(null)
    setActive(!active)
  }, [active])

  const clear = useCallback(() => {
    setSelected(null)
    setHovered(null)
  }, [])

  useEffect(() => {
    if (!active) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      setActive(false)
      setHovered(null)
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [active])

  return {
    active,
    hovered,
    selected,
    toggle,
    clear,
    onPointerMove,
    onPointerLeave: () => setHovered(null),
    onClickCapture,
  }
}
