// The child knows its generation. Matching it prevents stale events, but
// even an authenticated child can only propose an action to trusted UI.
export function receiver(frame, generation, accept, now = Date.now) {
  let until = 0, received = 0, active = true;
  function receive(event) {
    if (!active || event.source !== frame || event.origin !== 'null') return;
    const time = now();
    if (time >= until) { until = time + 1000; received = 0; }
    if (++received > 40) return;
    const data = event.data;
    if (!data || typeof data !== 'object' || data.generation !== generation || Object.keys(data).length !== 3) return;
    const { type, value } = data;
    if (type === 'height' && Number.isFinite(value)) return accept(type, Math.min(600, Math.max(48, Math.ceil(value))));
    if (typeof value !== 'string' || !value.trim() || value.length > 2000) return;
    if (type === 'error' || type === 'draft') accept(type, value);
    if (type === 'link' && /^https?:\/\//i.test(value)) {
      try {
        const url = new URL(value);
        if (!url.username && !url.password) accept(type, url.href);
      } catch {}
    }
  }
  return { receive, revoke() { active = false; } };
}
