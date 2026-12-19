import Logger from "./Logger.ts";
import { $animationFpsCap, $animationFpsCapEnabled } from "./stores.ts";

const frameLogger = new Logger("Animation Frame");

/**
 * One requestAnimationFrame loop shared by everything that repaints every frame
 * (the lyrics animator and the Kawarp backgrounds), capped by `$animationFpsCap`.
 *
 * Both have to render on the *same* frames: if each capped itself on its own
 * schedule, the page would still be repainted on the union of their frames.
 */

type FrameCallback = (timestamp: number) => void;

const callbacks = new Set<FrameCallback>();

// vsync timestamps jitter by a fraction of a millisecond. Without some slack a
// 60 fps cap on a 60 Hz display would drop every other frame.
const FRAME_SLACK_MS = 1;

// Same bounds and default as the settings slider. The value comes from the
// persisted settings blob, so it is validated rather than trusted.
const MIN_FPS_CAP = 15;
const MAX_FPS_CAP = 240;
const DEFAULT_FPS_CAP = 60;

const computeFrameInterval = (): number => {
  if (!$animationFpsCapEnabled.get()) return 0;
  const saved = Number($animationFpsCap.get());
  const fps = Number.isFinite(saved)
    ? Math.min(MAX_FPS_CAP, Math.max(MIN_FPS_CAP, saved))
    : DEFAULT_FPS_CAP;
  return 1000 / fps;
};

let frameInterval = computeFrameInterval();
const updateFrameInterval = () => {
  frameInterval = computeFrameInterval();
};
$animationFpsCapEnabled.listen(updateFrameInterval);
$animationFpsCap.listen(updateFrameInterval);

let lastRender = -Infinity;

const shouldRender = (timestamp: number): boolean => {
  if (frameInterval === 0) return true;
  const elapsed = timestamp - lastRender;
  if (elapsed < frameInterval - FRAME_SLACK_MS) return false;
  // Keep the phase so a 60 fps cap on a 144 Hz display averages out to 60,
  // but start over after a stall (hidden window, long task) instead of bursting.
  lastRender =
    elapsed >= frameInterval && elapsed < frameInterval * 2
      ? timestamp - (elapsed % frameInterval)
      : timestamp;
  return true;
};

// One-shot callbacks for the next rendered frame (see requestCappedFrame).
let pending = new Map<number, FrameCallback>();
let sparePending = new Map<number, FrameCallback>();
let nextPendingId = 1;

const run = (callback: FrameCallback, timestamp: number) => {
  // One throwing subscriber must not stop the others (or the loop).
  try {
    callback(timestamp);
  } catch (err) {
    frameLogger.error("Animation frame callback failed", err);
  }
};

const frame = (timestamp: number) => {
  if (!shouldRender(timestamp)) return;
  for (const callback of callbacks) run(callback, timestamp);
  if (pending.size > 0) {
    // Swap reusable maps so callbacks that reschedule land on the next frame
    // without allocating a new Map every frame.
    const due = pending;
    pending = sparePending;
    pending.clear();
    sparePending = due;
    for (const callback of due.values()) run(callback, timestamp);
    due.clear();
  }
};

// Popup Lyrics shows the page in a Document PiP window, which paints on its own
// frame clock. Driven from the main window's frames, about one popup frame in
// twenty was painted between two updates and showed the scroll standing still.
// Spotify's own Miniplayer is a Document PiP window too, so cache whether the
// current PiP window holds `.spicy-pip-wrapper` instead of querying every frame.
type PipAPI = {
  window?: Window | null;
  addEventListener?: (type: string, listener: EventListener) => void;
};

const getPipAPI = (): PipAPI | undefined =>
  (window as { documentPictureInPicture?: PipAPI }).documentPictureInPicture;

let cachedPipWindow: Window | null = null;
let cachedPipIsSpicy = false;
let pipPageHideCleanup: (() => void) | null = null;
let pipBodyObserver: MutationObserver | null = null;

const clearPipCache = () => {
  pipBodyObserver?.disconnect();
  pipBodyObserver = null;
  pipPageHideCleanup?.();
  pipPageHideCleanup = null;
  stopPopupLoop();
  cachedPipWindow = null;
  cachedPipIsSpicy = false;
};

const watchPipForWrapper = (w: Window) => {
  pipBodyObserver?.disconnect();
  pipBodyObserver = null;
  const doc = w.document;
  const root = doc.body ?? doc.documentElement;
  if (!root || typeof MutationObserver === "undefined") return;
  const hasBody = Boolean(doc.body);
  pipBodyObserver = new MutationObserver(() => {
    try {
      if (doc.querySelector(".spicy-pip-wrapper")) {
        cachedPipIsSpicy = true;
        pipBodyObserver?.disconnect();
        pipBodyObserver = null;
        ensureRunning();
        return;
      }
      // If we started on documentElement before <body> mounted, narrow once <body> exists.
      if (!hasBody && doc.body) {
        watchPipForWrapper(w);
      }
    } catch {
      pipBodyObserver?.disconnect();
      pipBodyObserver = null;
    }
  });
  pipBodyObserver.observe(root, { childList: true, subtree: !hasBody });
};

const inspectPipWindow = (w: Window | null | undefined): Window | null => {
  if (!w || w.closed) {
    if (cachedPipWindow !== null) clearPipCache();
    return null;
  }
  if (w !== cachedPipWindow) {
    clearPipCache();
    cachedPipWindow = w;
    try {
      cachedPipIsSpicy = Boolean(w.document.querySelector(".spicy-pip-wrapper"));
    } catch {
      cachedPipIsSpicy = false;
    }
    if (!cachedPipIsSpicy) {
      watchPipForWrapper(w);
    }
    const onHide = () => {
      if (cachedPipWindow === w) clearPipCache();
    };
    w.addEventListener("pagehide", onHide, { once: true });
    pipPageHideCleanup = () => w.removeEventListener("pagehide", onHide);
  }
  return cachedPipIsSpicy ? w : null;
};

const popupWindow = (): Window | null => inspectPipWindow(getPipAPI()?.window);

let drivingPopup: Window | null = null;
let mainRafId: number | null = null;
let popupRafId: number | null = null;

const hasWork = () => callbacks.size > 0 || pending.size > 0;

const stopPopupLoop = () => {
  if (popupRafId !== null && drivingPopup) {
    try {
      drivingPopup.cancelAnimationFrame(popupRafId);
    } catch {}
  }
  popupRafId = null;
  drivingPopup = null;
};

const stopMainLoop = () => {
  if (mainRafId !== null) {
    cancelAnimationFrame(mainRafId);
    mainRafId = null;
  }
};

const schedulePopupLoop = (popup: Window) => {
  if (!hasWork()) {
    stopPopupLoop();
    return;
  }
  if (drivingPopup === popup && popupRafId !== null) return;
  stopPopupLoop();
  drivingPopup = popup;
  popupRafId = popup.requestAnimationFrame(popupLoop);
};

const scheduleMainLoop = () => {
  if (mainRafId !== null || !hasWork()) return;
  if (document.hidden && !popupWindow()) return;
  mainRafId = requestAnimationFrame(loop);
};

let inFrame = false;

const ensureRunning = () => {
  if (inFrame || !hasWork()) return;
  const popup = popupWindow();
  if (popup) {
    if (drivingPopup !== popup || popupRafId === null) schedulePopupLoop(popup);
    if (!document.hidden) scheduleMainLoop();
    return;
  }
  if (!document.hidden) scheduleMainLoop();
};

const popupLoop = (timestamp: number) => {
  popupRafId = null;
  const popup = popupWindow();
  if (!popup || popup !== drivingPopup) {
    drivingPopup = null;
    if (!document.hidden) scheduleMainLoop();
    return;
  }
  if (!hasWork()) {
    drivingPopup = null;
    return;
  }
  // Callers compare against this window's performance.now(); the popup's clock
  // has its own origin.
  inFrame = true;
  try {
    frame(timestamp + (popup.performance.timeOrigin - performance.timeOrigin));
  } finally {
    inFrame = false;
  }
  if (hasWork() && drivingPopup === popup && popupRafId === null) {
    popupRafId = popup.requestAnimationFrame(popupLoop);
  }
};

const loop = (timestamp: number) => {
  mainRafId = null;
  const popup = popupWindow();
  if (!popup) {
    drivingPopup = null;
    if (document.hidden || !hasWork()) return;
    inFrame = true;
    try {
      frame(timestamp);
    } finally {
      inFrame = false;
    }
    if (hasWork() && !document.hidden && mainRafId === null) {
      mainRafId = requestAnimationFrame(loop);
    }
    return;
  }
  if (drivingPopup !== popup || popupRafId === null) {
    schedulePopupLoop(popup);
  }
  // Keep main ticking while visible so closing the popup is noticed immediately;
  // when hidden, popup's pagehide handler clears the cache and visibilitychange resumes main.
  if (hasWork() && !document.hidden && mainRafId === null) {
    mainRafId = requestAnimationFrame(loop);
  }
};

document.addEventListener("visibilitychange", () => {
  if (!document.hidden) {
    ensureRunning();
  } else if (!popupWindow()) {
    stopMainLoop();
  }
});

getPipAPI()?.addEventListener?.("enter", () => {
  clearPipCache();
  ensureRunning();
});

/** Run `callback` on every rendered frame. Returns a function that unsubscribes it. */
export function onAnimationFrame(callback: FrameCallback): () => void {
  callbacks.add(callback);
  ensureRunning();
  return () => {
    callbacks.delete(callback);
    if (!hasWork()) {
      stopMainLoop();
      stopPopupLoop();
    }
  };
}

/**
 * requestAnimationFrame, but on the next frame the cap lets through. For
 * JS-driven motion that should not redraw the page more often than the lyrics do.
 */
export function requestCappedFrame(callback: FrameCallback): number {
  const id = nextPendingId++;
  pending.set(id, callback);
  ensureRunning();
  return id;
}

export function cancelCappedFrame(id: number): void {
  pending.delete(id);
  if (!hasWork()) {
    stopMainLoop();
    stopPopupLoop();
  }
}
