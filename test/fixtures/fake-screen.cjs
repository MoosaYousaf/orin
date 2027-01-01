#!/usr/bin/env node
// A stand-in for the screen helper. FAKE_SCREEN_LOG gets one line per request. FAKE_SCREEN picks the front app or a fault:
// own (Keychain Access in front), shell (Terminal), moved (the window changes at the second step), blind (no permissions).
const fs = require('node:fs');
const mode = process.env.FAKE_SCREEN || '';
const request = JSON.parse(fs.readFileSync(0, 'utf8'));
if (process.env.FAKE_SCREEN_LOG) fs.appendFileSync(process.env.FAKE_SCREEN_LOG, JSON.stringify(request) + '\n');
const reply = o => { process.stdout.write(JSON.stringify(o) + '\n'); process.exit(0); };
const frame = { x: 100, y: 50, width: 800, height: 600 };
const app = mode === 'own' ? { name: 'Keychain Access', bundle: 'com.apple.keychainaccess' } : mode === 'shell' ? { name: 'Terminal', bundle: 'com.apple.Terminal' } : { name: 'Notes', bundle: 'com.apple.Notes' };
const access = { accessibility: mode !== 'blind', capture: mode !== 'blind' };
if (request.do === 'status' || request.do === 'allow') reply(access);
if (request.do === 'find') reply(request.app && request.app !== app.name ? { error: 'No open window of that app was found.' } : { pid: 4242, window: 7, frame, ...app });
if (request.do === 'look') reply(mode === 'blind' ? { frame, controls: [] } : { frame, controls: [{ role: 'button', name: 'Save', x: 140, y: 70 }, { role: 'password field', name: 'Password', x: 300, y: 200 }], ...(request.image ? { image: Buffer.from('jpeg').toString('base64'), width: 400, height: 300 } : {}) });
if (request.do === 'activate') reply({ strokes: 9 });
if (request.do === 'act') reply(mode === 'moved' && request.step.action === 'type' ? { error: 'The window changed.' } : { ok: true });
reply({ error: 'The request is unknown.' });
