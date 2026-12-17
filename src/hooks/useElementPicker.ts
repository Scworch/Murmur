import { useCallback, useEffect, useRef, useState } from 'react'
import type { MouseEvent, PointerEvent } from 'react'
import type { Page } from '../types'
import type { InterfaceLanguage } from '../i18n'
import { translateMessage } from '../i18n'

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
  home: 'Page / Home',
  sessions: 'Page / Sessions',
  thoughts: 'Page / Thoughts',
  projects: 'Page / Projects',
  settings: 'Page / Settings',
}

function selectorFor(element: Element): string {
  const segments: string[] = []
  let current: Element | null = element

  while (current) {
    const tag = current.tagName.toLowerCase()
    if (current.id) {
      segments.unshift(`${tag}#${CSS.escape(current.id)}`)
      break
    }

    const debugName = current.getAttribute('data-debug-name')
    if (debugName) {
      const debugSelector = `${tag}[data-debug-name=${JSON.stringify(debugName)}]`
      if (document.querySelectorAll(debugSelector).length === 1) {
        segments.unshift(debugSelector)
        break
      }
    }

    const classes = Array.from(current.classList)
      .filter((className) => className !== 'lucide')
      .slice(0, 2)
      .map((className) => `.${CSS.escape(className)}`)
      .join('')
    const siblings = current.parentElement
      ? Array.from(current.parentElement.children).filter((sibling) => sibling.tagName === current?.tagName)
      : []
    const position = siblings.length > 1
      ? `:nth-of-type(${siblings.indexOf(current) + 1})`
      : ''
    segments.unshift(`${tag}${classes}${position}`)

    if (current.classList.contains('app-shell')) break
    current = current.parentElement
  }

  return segments.join(' > ')
}

function elementKind(element: Element): string {
  const tag = element.tagName.toLowerCase()
  if (tag === 'svg' || element.closest('svg') === element) return 'Icon'
  if (tag === 'button' || element.getAttribute('role') === 'button') return 'Button'
  if (tag === 'a' || element.getAttribute('role') === 'link') return 'Link'
  if (tag === 'input') return 'Input'
  if (tag === 'select') return 'Select control'
  if (tag === 'textarea') return 'Text area'
  if (/^h[1-6]$/.test(tag)) return 'Heading'
  if (['p', 'span', 'strong', 'small', 'label', 'time', 'code', 'dt', 'dd', 'th', 'td'].includes(tag)) {
    return 'Text block'
  }
  if (['main', 'section', 'aside', 'header', 'footer', 'nav', 'article', 'table', 'ul', 'ol'].includes(tag)) {
    return 'Region'
  }
  return 'Block'
}

function elementName(element: Element): string {
  const ariaLabel = element.getAttribute('aria-label')
  const title = element.getAttribute('title')
  const tag = element.tagName.toLowerCase()
  const iconClass = tag === 'svg'
    ? Array.from(element.classList).find((className) => className.startsWith('lucide-') && className !== 'lucide')
    : undefined
  const iconName = iconClass?.slice('lucide-'.length)
  const text = element.children.length === 0
    ? element.textContent?.trim().replace(/\s+/g, ' ')
    : ''
  const content = ariaLabel ?? title ?? iconName ?? text
  if (content) return content.length > 64 ? `${content.slice(0, 61)}…` : content
  return element.getAttribute('data-debug-name') ?? `<${tag}>`
}

function translatePath(path: string, translate: (message: string) => string): string {
  return path.split(' / ').map(translate).join(' / ')
}

function locationFor(
  element: Element,
  page: Page,
  translate: (message: string) => string,
): string {
  const labels: string[] = []
  let current: Element | null = element
  while (current) {
    const label = current.getAttribute('data-debug-name')
    if (label) labels.unshift(translatePath(label, translate))
    if (current.classList.contains('app-shell')) break
    current = current.parentElement
  }
  return labels.length > 0 ? labels.slice(-3).join(' › ') : translatePath(pageNames[page], translate)
}

function inspectTarget(
  target: Element,
  page: Page,
  translate: (message: string) => string,
): ElementInspection | null {
  if (target.closest('[data-picker-control]')) return null
  const element = target.closest('svg') ?? target
  const bounds = element.getBoundingClientRect()
  const role = element.getAttribute('role')

  return {
    label: `${translate(elementKind(element))} / ${translatePath(elementName(element), translate)} · ${locationFor(element, page, translate)}`,
    selector: selectorFor(element),
    tagName: element.tagName.toLowerCase(),
    role,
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

export function useElementPicker(page: Page, language: InterfaceLanguage) {
  const translate = useCallback(
    (message: string) => translateMessage(language, message),
    [language],
  )
  const [active, setActive] = useState(false)
  const [hovered, setHovered] = useState<ElementInspection | null>(null)
  const [selected, setSelected] = useState<ElementInspection | null>(null)
  const pointerPosition = useRef<{ x: number; y: number } | null>(null)

  const inspectAt = useCallback((x: number, y: number) => {
    const target = document.elementFromPoint(x, y)
    const next = target ? inspectTarget(target, page, translate) : null
    setHovered((current) => next && sameInspection(current, next) ? current : next)
  }, [page, translate])

  const onPointerMove = useCallback((event: PointerEvent<HTMLElement>) => {
    pointerPosition.current = { x: event.clientX, y: event.clientY }
    inspectAt(event.clientX, event.clientY)
  }, [inspectAt])

  const onClickCapture = useCallback((event: MouseEvent<HTMLElement>) => {
    if (!active) return
    const target = document.elementFromPoint(event.clientX, event.clientY) ?? event.target
    if (!(target instanceof Element) || target.closest('[data-picker-control]')) return

    const inspection = inspectTarget(target, page, translate)
    if (!inspection) return

    event.preventDefault()
    event.stopPropagation()
    setSelected(inspection)
    setHovered(null)
    setActive(false)
  }, [active, page, translate])

  const toggle = useCallback(() => {
    if (active) {
      pointerPosition.current = null
      setHovered(null)
    }
    setActive(!active)
  }, [active])

  const clear = useCallback(() => {
    setSelected(null)
    setHovered(null)
  }, [])

  useEffect(() => {
    let frame = 0
    const blockedKeys = new Set([
      'Tab',
      'Enter',
      ' ',
      'Space',
      'ArrowUp',
      'ArrowDown',
      'ArrowLeft',
      'ArrowRight',
      'Home',
      'End',
    ])
    const refreshAtPointer = () => {
      if (frame) return
      frame = window.requestAnimationFrame(() => {
        frame = 0
        const point = pointerPosition.current
        if (point) inspectAt(point.x, point.y)
      })
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (active && event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        pointerPosition.current = null
        setActive(false)
        setHovered(null)
        return
      }

      if (blockedKeys.has(event.key) || event.code === 'Space') {
        event.preventDefault()
        event.stopPropagation()
      }
    }
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === ' ' || event.code === 'Space') {
        event.preventDefault()
        event.stopPropagation()
      }
    }

    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('keyup', onKeyUp, true)
    if (active) {
      window.addEventListener('scroll', refreshAtPointer, true)
      window.addEventListener('resize', refreshAtPointer)
      window.visualViewport?.addEventListener('scroll', refreshAtPointer)
      window.visualViewport?.addEventListener('resize', refreshAtPointer)
    } else {
      pointerPosition.current = null
    }

    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('keyup', onKeyUp, true)
      if (active) {
        window.removeEventListener('scroll', refreshAtPointer, true)
        window.removeEventListener('resize', refreshAtPointer)
        window.visualViewport?.removeEventListener('scroll', refreshAtPointer)
        window.visualViewport?.removeEventListener('resize', refreshAtPointer)
      }
      if (frame) window.cancelAnimationFrame(frame)
    }
  }, [active, inspectAt])

  return {
    active,
    hovered,
    selected,
    toggle,
    clear,
    onPointerMove,
    onPointerLeave: () => {
      pointerPosition.current = null
      setHovered(null)
    },
    onClickCapture,
  }
}
