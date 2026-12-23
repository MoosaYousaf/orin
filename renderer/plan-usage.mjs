// What the usage ring and Settings show for a plan reading. When a reading has expired, its last numbers stay visible
// with their own time (old: true). A window that has reset since then has no known use, so its `used` is null.
export function shownUsage(reading, now = Date.now()) {
  if (!reading) return null;
  if (reading.windows.length || !reading.last) return { ...reading, old: false };
  const { plan, at, windows } = reading.last;
  return { ...reading, plan, at, old: true, note: reading.status === 'stale' ? '' : reading.note,
    windows: windows.map(w => (w.resetsAt && w.resetsAt <= now ? { ...w, used: null } : w)) };
}
