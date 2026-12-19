import SimpleBar from "simplebar";
import {
  IsMouseInLyricsPage,
  LyricsPageMouseEnter,
  LyricsPageMouseLeave,
  SetIsMouseInLyricsPage,
} from "../Page/IsHovering.ts";
import { PageContainer } from "../../../components/Pages/PageView.ts";

if (typeof document !== "undefined") {
  // We mount SimpleBar explicitly and never use data-simplebar HTML auto-init,
  // so disconnect the library's document-wide MutationObserver.
  (SimpleBar as unknown as { removeObserver?: () => void }).removeObserver?.();
  // SimpleBar checks ::-webkit-scrollbar before scrollbarWidth, forcing a style recalc
  // on every mount/resize even though it always returns 0 when either property exists.
  if (
    "scrollbarWidth" in document.documentElement.style ||
    "-ms-overflow-style" in document.documentElement.style
  ) {
    (SimpleBar.prototype as { getScrollbarWidth: () => number }).getScrollbarWidth = () => 0;
  }
}

export let ScrollSimplebar: any | null = null;

const ElementEventQuery = ".ContentBox .LyricsContainer";

let cachedLyricsContent: HTMLElement | null = null;
let cachedEventEl: HTMLElement | null = null;
let draggingObserver: MutationObserver | null = null;
let lastDragging = false;

const scrollSimplebarListeners = new Set<(mounted: boolean) => void>();

export function onScrollSimplebarChange(callback: (mounted: boolean) => void): () => void {
  scrollSimplebarListeners.add(callback);
  return () => {
    scrollSimplebarListeners.delete(callback);
  };
}

function notifyScrollSimplebarChange(mounted: boolean) {
  for (const listener of scrollSimplebarListeners) listener(mounted);
}

// SimpleBar puts this class on its root for the whole of a thumb drag.
export function IsScrollbarDragging(): boolean {
  return ScrollSimplebar?.el?.classList.contains("simplebar-dragging") ?? false;
}

function syncScrollbarVisibility() {
  if (!cachedLyricsContent || !ScrollSimplebar) return;
  const hide = !IsMouseInLyricsPage && !IsScrollbarDragging();
  if (cachedLyricsContent.classList.contains("hide-scrollbar") !== hide) {
    cachedLyricsContent.classList.toggle("hide-scrollbar", hide);
  }
}

const handleMouseEnter = () => {
  LyricsPageMouseEnter();
  syncScrollbarVisibility();
};

const handleMouseLeave = () => {
  LyricsPageMouseLeave();
  syncScrollbarVisibility();
};

function teardownSimplebar(notify: boolean) {
  draggingObserver?.disconnect();
  draggingObserver = null;
  lastDragging = false;
  if (cachedEventEl) {
    cachedEventEl.removeEventListener("mouseenter", handleMouseEnter);
    cachedEventEl.removeEventListener("mouseleave", handleMouseLeave);
    cachedEventEl = null;
  }
  cachedLyricsContent = null;
  ScrollSimplebar?.unMount();
  ScrollSimplebar = null;
  SetIsMouseInLyricsPage(false);
  if (notify) notifyScrollSimplebarChange(false);
}

export function MountScrollSimplebar() {
  if (!PageContainer) {
    console.warn("Cannot mount ScrollSimplebar: PageContainer not found");
    return;
  }
  const LyricsContainer = PageContainer.querySelector<HTMLElement>(
    ".LyricsContainer .LyricsContent"
  );

  if (!LyricsContainer) {
    console.warn("Cannot mount ScrollSimplebar: LyricsContainer not found");
    return;
  }

  if (ScrollSimplebar || draggingObserver || cachedEventEl) {
    teardownSimplebar(false);
  }

  // The popup's lyrics can be a few hundred px tall over a very long list, where
  // the default 25px thumb is a hard target.
  const scrollbarMinSize = LyricsContainer.closest(".spicy-pip-wrapper") ? 36 : 25;
  ScrollSimplebar = new SimpleBar(LyricsContainer, { autoHide: false, scrollbarMinSize });
  cachedLyricsContent = LyricsContainer;

  const eventEl = PageContainer.querySelector<HTMLElement>(ElementEventQuery);
  if (eventEl) {
    cachedEventEl = eventEl;
    eventEl.addEventListener("mouseenter", handleMouseEnter);
    eventEl.addEventListener("mouseleave", handleMouseLeave);
  }

  const simpleBarEl = ScrollSimplebar?.el as HTMLElement | undefined;
  if (simpleBarEl) {
    lastDragging = simpleBarEl.classList.contains("simplebar-dragging");
    draggingObserver = new MutationObserver(() => {
      const dragging = IsScrollbarDragging();
      if (dragging === lastDragging) return;
      lastDragging = dragging;
      syncScrollbarVisibility();
    });
    draggingObserver.observe(simpleBarEl, {
      attributes: true,
      attributeFilter: ["class"],
    });
  }

  syncScrollbarVisibility();
  notifyScrollSimplebarChange(true);
}

export function ClearScrollSimplebar() {
  teardownSimplebar(true);
}

export function RecalculateScrollSimplebar() {
  ScrollSimplebar?.recalculate();
}
