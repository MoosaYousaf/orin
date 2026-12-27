// Plan limits of the CLI subscriptions, from main's 'limits' event and the limits:get handler.
import { useEffect } from 'react';
import { set, getState, useStore, call, toast } from './store.js';
import { shownUsage } from './plan-usage.mjs';

export const WARN = 80, CRITICAL = 95;
export const level = used => (used >= CRITICAL ? 'full' : used >= WARN ? 'high' : '');

// "at 4:40 PM" today, "Sat 10:00 PM" this week, else "Nov 1".
export function resetText(ms) {
  if (!ms) return '';
  const date = new Date(ms), now = new Date();
  const time = date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (date.toDateString() === now.toDateString()) return `resets at ${time}`;
  if (ms - now < 6 * 24 * 3600 * 1000) return `resets ${date.toLocaleDateString([], { weekday: 'short' })} ${time}`;
  return `resets ${date.toLocaleDateString([], { month: 'short', day: 'numeric' })}`;
}
export const leftText = w => (w.total ? `${w.left} of ${w.total} left` : `${100 - w.used}% left`);
// The banked resets of a plan (Codex), for the ring and Settings.
export const resetsText = resets => `${resets.count} banked reset${resets.count === 1 ? '' : 's'}${resets.expiresAt ? `, ${resets.count === 1 ? 'use' : 'use the first'} by ${new Date(resets.expiresAt).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}` : ''}`;
// The line under or next to a window's bar. used is null after a reset with no new reading (plan-usage.mjs).
export const windowText = w => (w.used == null ? 'Reset. No new reading yet' : [leftText(w), resetText(w.resetsAt)].filter(Boolean).join(' · '));
export function agoText(ms) {
  const minutes = Math.round((Date.now() - ms) / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  return minutes < 48 * 60 ? `${Math.round(minutes / 60)} h ago` : `${Math.round(minutes / 1440)} days ago`;
}

// One warning per usage window and level (80%, 95%) until the window resets.
const warned = new Set();
function warn(cli, reading) {
  const lines = [];
  for (const w of reading.windows || []) {
    const at = w.used >= CRITICAL ? CRITICAL : w.used >= WARN ? WARN : 0, key = `${cli}:${w.id}:${at}:${w.resetsAt}`;
    if (!at || warned.has(key)) continue;
    warned.add(key);
    lines.push(`${w.label} ${w.used}% used, ${leftText(w)}${w.resetsAt ? `, ${resetText(w.resetsAt)}` : ''}`);
  }
  if (lines.length) toast(`${reading.plan}: near the usage limit. ${lines.join('. ')}.`);
}

export function receive({ cli, ...reading }) {
  set(s => ({ limits: { ...s.limits, [cli]: reading } }));
  warn(cli, reading);
}
window.orin.on('limits', receive);

// The limits of a connection's CLI: read when the conversation opens, then every minute while the window is visible,
// so the ring follows use in other apps and during a long reply. Main shares one reading per CLI (60 s cache), and the
// reads are free (no model call).
const POLL_MS = 60 * 1000;
export function useLimits(connectionId, cli) {
  const reading = useStore(s => (cli ? s.limits?.[cli] : null));
  useEffect(() => {
    if (!cli) return;
    const read = () => { if (document.visibilityState === 'visible') refreshLimits(connectionId, cli, POLL_MS - 5000); };
    read();
    const expiry = reading?.expiresAt;
    const timer = setInterval(read, POLL_MS);
    const reset = expiry && setTimeout(read, Math.max(0, Math.min(expiry - Date.now() + 1, POLL_MS)));
    document.addEventListener('visibilitychange', read);
    return () => { clearInterval(timer); clearTimeout(reset); document.removeEventListener('visibilitychange', read); };
  }, [connectionId, cli, reading?.expiresAt]);
  return shownUsage(reading);
}
export function refreshLimits(connectionId, cli, maxAge = 60 * 1000) {
  const cached = getState().limits?.[cli];
  if (cached && !(cached.expiresAt <= Date.now()) && Date.now() - cached.at < maxAge) return;
  call('limits:get', connectionId).then(reading => reading && receive({ cli, ...reading })).catch(() => {});
}
