import { useEffect } from 'react'

// Delegate to cover DSH-created buttons as well (modal close, portaled
// menus, search clear). Only controls belonging to Agent Market opt in.
export function useMarketTips(zh: boolean) {
  useEffect(() => {
    let anchor: HTMLElement | undefined
    let timer: number | undefined
    const tip = document.createElement('div')
    tip.className = 'am-tip'
    tip.setAttribute('role', 'tooltip')
    tip.popover = 'manual'
    const hide = () => {
      window.clearTimeout(timer)
      anchor = undefined
      tip.remove()
    }
    const identify = (target: EventTarget | null) => {
      if (!(target instanceof Element)) return
      const node = target.closest<HTMLElement>('button, summary, [role="menuitem"], [role="menuitemradio"], [role="option"], [data-am-tip]')
      if (!node || !(node.closest('.am-page, .am-dialog') || node.querySelector('[data-am-menu], .am-sidebar-icon'))) return
      if (node.matches('summary, [role^="menuitem"], [role="option"], [data-am-tip]') || node.querySelector('svg, img')) return node
    }
    const enter = (event: PointerEvent | FocusEvent) => {
      if (event instanceof PointerEvent && event.pointerType === 'touch') return
      const node = identify(event.target)
      if (!node || node === anchor || (event.type === 'focusin' && !node.matches(':focus-visible'))) return
      hide()
      const action = node.dataset.amTip || node.getAttribute('aria-label') || node.innerText.trim().split('\n')[0]
      if (!action) return
      anchor = node
      timer = window.setTimeout(() => {
        if (!node.isConnected || !node.getClientRects().length || node !== anchor) return hide()
        const prefix = node.matches('summary') ? (zh ? '展开或收起 · ' : 'Expand or collapse · ') : ''
        tip.textContent = prefix + action
        document.body.append(tip)
        tip.showPopover?.()
        const box = node.getBoundingClientRect()
        const x = box.left + (box.width - tip.offsetWidth) / 2
        const y = box.top - tip.offsetHeight - 7
        tip.style.left = Math.max(6, Math.min(x, innerWidth - tip.offsetWidth - 6)) + 'px'
        tip.style.top = Math.max(6, Math.min(y > 6 ? y : box.bottom + 7, innerHeight - tip.offsetHeight - 6)) + 'px'
      }, event.type === 'focusin' ? 80 : 200)
    }
    const leave = (event: PointerEvent | FocusEvent) => {
      if (event.target instanceof Node && anchor?.contains(event.target) &&
        !(event.relatedTarget instanceof Node && anchor.contains(event.relatedTarget))) hide()
    }
    const events = new AbortController()
    const options = { capture: true, signal: events.signal }
    document.addEventListener('pointerover', enter, options)
    document.addEventListener('pointerout', leave, options)
    document.addEventListener('focusin', enter, options)
    document.addEventListener('focusout', leave, options)
    document.addEventListener('pointerdown', hide, options)
    document.addEventListener('keydown', hide, options)
    document.addEventListener('scroll', hide, options)
    window.addEventListener('resize', hide, options)
    window.addEventListener('blur', hide, options)
    return () => { events.abort(); hide() }
  }, [zh])
}
