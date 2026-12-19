export type PostPaintCancel = () => void;

interface PostPaintOptions {
  /** Skip visual-only work while document is hidden (unless driving an open PiP window). */
  visualOnly?: boolean;
  /** Use the open Document Picture-in-Picture window's rAF when the main window is hidden. */
  allowInPip?: boolean;
}

function getOpenSpicyPipWindow(): Window | null {
  const pip = (window as { documentPictureInPicture?: { window?: Window | null } })
    .documentPictureInPicture?.window;
  if (!pip || pip.closed) return null;
  try {
    return pip.document.querySelector(".spicy-pip-wrapper") ? pip : null;
  } catch {
    return null;
  }
}

/**
 * Schedules non-critical work after the current frame paints.
 * Avoids running inside the click event's INP processing or before paint.
 */
export function schedulePostPaint(fn: () => void, options: PostPaintOptions = {}): PostPaintCancel {
  const { visualOnly = false, allowInPip = false } = options;
  let cancelled = false;
  let executed = false;
  let rafId: number | null = null;
  let rafWindow: Window | null = null;
  let timerId: ReturnType<typeof setTimeout> | null = null;
  let visCleanup: (() => void) | null = null;
  let pipHideCleanup: (() => void) | null = null;

  const clearHandles = () => {
    if (rafId !== null && rafWindow) {
      try {
        rafWindow.cancelAnimationFrame(rafId);
      } catch {}
      rafId = null;
      rafWindow = null;
    }
    if (timerId !== null) {
      clearTimeout(timerId);
      timerId = null;
    }
    visCleanup?.();
    visCleanup = null;
    pipHideCleanup?.();
    pipHideCleanup = null;
  };

  const cancel = () => {
    cancelled = true;
    clearHandles();
  };

  const fire = () => {
    if (cancelled || executed) return;
    executed = true;
    clearHandles();
    fn();
  };

  const scheduleFallbackTimeout = () => {
    if (timerId !== null || cancelled || executed) return;
    timerId = setTimeout(fire, 0);
  };

  const runAfterPaint = (targetWindow: Window) => {
    rafWindow = targetWindow;
    rafId = targetWindow.requestAnimationFrame(() => {
      rafId = null;
      rafWindow = null;
      if (cancelled || executed) return;
      scheduleFallbackTimeout();
    });

    if (targetWindow !== window) {
      // If the PiP window closes before the next vsync, run immediately via setTimeout(0).
      const onHide = () => {
        if (!visualOnly) scheduleFallbackTimeout();
        else clearHandles();
      };
      targetWindow.addEventListener("pagehide", onHide, { once: true });
      pipHideCleanup = () => targetWindow.removeEventListener("pagehide", onHide);
    } else if (allowInPip && !visualOnly) {
      // If the main window hides before this rAF paints, do not stall non-visual work.
      const onHide = () => {
        if (!document.hidden || cancelled || executed) return;
        const pip = getOpenSpicyPipWindow();
        clearHandles();
        if (pip) {
          runAfterPaint(pip);
        } else {
          scheduleFallbackTimeout();
        }
      };
      document.addEventListener("visibilitychange", onHide);
      visCleanup = () => document.removeEventListener("visibilitychange", onHide);
    }
  };

  if (document.hidden) {
    const pipWindow = allowInPip ? getOpenSpicyPipWindow() : null;
    if (pipWindow) {
      runAfterPaint(pipWindow);
      return cancel;
    }
    if (visualOnly) {
      const onVisible = () => {
        if (document.hidden) return;
        visCleanup?.();
        visCleanup = null;
        if (!cancelled && !executed) runAfterPaint(window);
      };
      document.addEventListener("visibilitychange", onVisible);
      visCleanup = () => document.removeEventListener("visibilitychange", onVisible);
      return cancel;
    }
    scheduleFallbackTimeout();
    return cancel;
  }

  runAfterPaint(window);
  return cancel;
}
