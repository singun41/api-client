import { useLayoutEffect, type RefObject } from "react";

export const supportsPopover = typeof HTMLElement !== "undefined" && typeof HTMLElement.prototype.showPopover === "function";
const edge = 8;
const gap = 6;
const maxHeight = 264;

export function useAnchoredPopup(
  expanded: boolean,
  anchor: RefObject<HTMLElement | null>,
  popup: RefObject<HTMLUListElement | null>,
  onDismiss: () => void,
  minWidth = 148,
) {
  useLayoutEffect(() => {
    if (!expanded || !anchor.current || !popup.current) return;
    const control = anchor.current;
    const list = popup.current;
    const pane = control.closest(".pane-body");

    function position() {
      const rect = control.getBoundingClientRect();
      const paneBounds = pane?.getBoundingClientRect();
      const visibleTop = Math.max(0, paneBounds?.top ?? 0);
      const visibleBottom = Math.min(window.innerHeight, paneBounds?.bottom ?? window.innerHeight);
      if (rect.bottom <= visibleTop || rect.top >= visibleBottom) {
        onDismiss();
        return;
      }
      const width = Math.min(Math.max(rect.width, minWidth), window.innerWidth - edge * 2);
      const below = window.innerHeight - rect.bottom - gap - edge;
      const above = rect.top - gap - edge;
      list.style.width = width + "px";
      const upward = below < Math.min(list.scrollHeight + 2, maxHeight) && above > below;
      list.style.left = Math.max(edge, Math.min(rect.left, window.innerWidth - width - edge)) + "px";
      list.style.top = upward ? "auto" : rect.bottom + gap + "px";
      list.style.bottom = upward ? window.innerHeight - rect.top + gap + "px" : "auto";
      list.style.maxHeight = Math.max(0, Math.min(upward ? above : below, maxHeight)) + "px";
    }

    function dismiss(event: PointerEvent) {
      if (event.target instanceof Node && !control.contains(event.target) && !list.contains(event.target)) onDismiss();
    }

    function onScroll(event: Event) {
      if (event.target !== list) position();
    }

    if (supportsPopover) list.showPopover();
    position();
    const observer = new ResizeObserver(position);
    observer.observe(control);
    observer.observe(list);
    document.addEventListener("pointerdown", dismiss);
    window.addEventListener("resize", position);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      observer.disconnect();
      if (supportsPopover && list.matches(":popover-open")) list.hidePopover();
      document.removeEventListener("pointerdown", dismiss);
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [anchor, expanded, minWidth, onDismiss, popup]);
}

export function useVisiblePopupOption(
  expanded: boolean,
  popup: RefObject<HTMLUListElement | null>,
  active: number,
) {
  useLayoutEffect(() => {
    const list = popup.current;
    const option = list?.children.item(active);
    if (!expanded || !list || !option) return;
    const bounds = list.getBoundingClientRect();
    const row = option.getBoundingClientRect();
    if (row.top < bounds.top + 4) list.scrollTop -= bounds.top + 4 - row.top;
    if (row.bottom > bounds.bottom - 4) list.scrollTop += row.bottom - bounds.bottom + 4;
  }, [active, expanded, popup]);
}
