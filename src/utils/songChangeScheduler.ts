import { schedulePostPaint, type PostPaintCancel } from "./postPaint.ts";

export type SongChangeHandler = (event: any) => void;

const RAPID_SKIP_WINDOW_MS = 400;
const RAPID_SKIP_DEBOUNCE_MS = 180;

const immediateHandlers = new Set<SongChangeHandler>();
const scheduledHandlers = new Set<SongChangeHandler>();

let lastEventAt = -Infinity;
let generation = 0;
let latestEventUri: string | undefined;
let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let cancelPostPaint: PostPaintCancel | null = null;

function clearPending() {
  if (debounceTimer !== null) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  cancelPostPaint?.();
  cancelPostPaint = null;
}

function flushScheduled(gen: number, event: any, eventUri: string | undefined) {
  if (gen !== generation) return;
  if (eventUri && latestEventUri && latestEventUri !== eventUri) return;
  for (const handler of scheduledHandlers) {
    try {
      handler(event);
    } catch (err) {
      console.error("[SpicyLyrics] Scheduled songchange handler failed", err);
    }
  }
}

/**
 * Registers a synchronous songchange hook for cheap race guards and resets.
 */
export function onSongChangeImmediate(handler: SongChangeHandler): () => void {
  immediateHandlers.add(handler);
  return () => immediateHandlers.delete(handler);
}

/**
 * Registers a heavy songchange reaction. First changes run post-paint with
 * zero debounce; repeat skips within 400 ms share one 180 ms trailing timer.
 */
export function onSongChangeScheduled(handler: SongChangeHandler): () => void {
  scheduledHandlers.add(handler);
  return () => scheduledHandlers.delete(handler);
}

export function dispatchScheduledSongChange(event: any): void {
  const now = performance.now();
  const isRapidSkip = now - lastEventAt <= RAPID_SKIP_WINDOW_MS;
  lastEventAt = now;

  const gen = ++generation;
  const eventUri: string | undefined = event?.data?.item?.uri;
  latestEventUri = eventUri;
  clearPending();

  for (const handler of immediateHandlers) {
    try {
      handler(event);
    } catch (err) {
      console.error("[SpicyLyrics] Immediate songchange handler failed", err);
    }
  }
  const runPostPaint = () => {
    cancelPostPaint = schedulePostPaint(
      () => {
        cancelPostPaint = null;
        flushScheduled(gen, event, eventUri);
      },
      { allowInPip: true }
    );
  };

  if (!isRapidSkip) {
    runPostPaint();
    return;
  }

  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    if (gen !== generation) return;
    runPostPaint();
  }, RAPID_SKIP_DEBOUNCE_MS);
}
