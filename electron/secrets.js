const fs = require('node:fs');
const { writeJson } = require('./atomic');

// API keys and MCP credentials, encrypted with the OS keychain through Electron safeStorage.
// The file holds only ciphertext; values never go to the renderer.
// The key for the file is the "Orin Safe Storage" Keychain item. macOS can ask again for access to it after an update
// that changes how Orchestaff is signed (for example, from a local build to a signed release). A denied or failed unlock
// leaves the file unchanged and shows LOCKED once, so the user knows why a saved key seems missing.
const LOCKED = 'Orchestaff cannot unlock its saved API keys and connector sign-ins. This can occur after an update changes how Orchestaff is signed. Quit and open Orchestaff again, and choose Always Allow when macOS asks about "Orin Safe Storage". If macOS does not ask, enter the keys again in Settings.';
class Secrets {
  constructor(file, safeStorage) {
    this.file = file;
    this.safe = safeStorage;
    try {
      this.data = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!this.data || typeof this.data !== 'object' || Array.isArray(this.data) || Object.values(this.data).some(v => typeof v !== 'string')) throw new Error('Invalid secrets file.');
    } catch (error) {
      this.data = {};
      if (error.code !== 'ENOENT') {
        const backup = `${file}.corrupt-${Date.now()}`;
        fs.renameSync(file, backup);
        this.warning = `Saved credentials could not be read. A recovery copy is at ${backup}.`;
      }
    }
  }
  available() { return this.safe.isEncryptionAvailable(); }
  get(key) {
    const value = this.data[key];
    if (!value) return null;
    try { return JSON.parse(this.safe.decryptString(Buffer.from(value, 'base64'))); }
    catch { this.warning ||= LOCKED; return null; }
  }
  has(key) { return key in this.data; }
  set(key, value) {
    if (value === null || value === undefined || value === '') delete this.data[key];
    else {
      if (!this.available()) throw new Error('macOS Keychain encryption is unavailable, so Orchestaff cannot store secrets.');
      this.data[key] = this.safe.encryptString(JSON.stringify(value)).toString('base64');
    }
    writeJson(this.file, this.data);
  }
  removePrefix(prefix) {
    const keys = Object.keys(this.data).filter(k => k.startsWith(prefix));
    if (!keys.length) return;
    for (const key of keys) delete this.data[key];
    writeJson(this.file, this.data);
  }
}

module.exports = { Secrets, LOCKED };
