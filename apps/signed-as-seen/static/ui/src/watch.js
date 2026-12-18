/**
 * Keeps an open packet honest. While the tab is visible it asks the server every 5 s
 * (for up to 10 minutes after load or after the tab becomes visible again) and reloads when
 * the request's status changed, or, once approved, when the packet itself changed.
 * Waiting requests do not reload on a changed amount, so a stale click is still refused with the diff.
 */
export function createWatcher({ doc, invoke, getShown, reload, now, setTimer, clearTimer, intervalMs = 5000, idleMs = 10 * 60 * 1000 }) {
  let timer = null;
  let startedAt = now();

  async function pollOnce() {
    const shown = getShown();
    if (!shown) return;
    try {
      const r = await invoke("saa.refresh");
      if (!r || !r.status) return;
      if (r.status !== shown.status || (shown.status === "Ready to pay" && r.hash && r.hash !== shown.hash)) await reload();
    } catch { /* the next tick retries */ }
  }

  function start() {
    stop();
    const shown = getShown();
    if (!shown || (shown.status !== "Ready to pay" && shown.status !== "Waiting for approval")) return;
    startedAt = now();
    timer = setTimer(() => { if (doc.visibilityState === "visible" && now() - startedAt < idleMs) pollOnce(); }, intervalMs);
  }

  function stop() {
    if (timer !== null) clearTimer(timer);
    timer = null;
  }

  function onVisible() {
    if (doc.visibilityState !== "visible" || !getShown()) return;
    start(); // resets the 10-minute window
    return pollOnce(); // and checks right now
  }

  doc.addEventListener("visibilitychange", onVisible);
  return { start, stop, pollOnce, onVisible };
}
