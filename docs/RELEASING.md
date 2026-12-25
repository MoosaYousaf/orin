# Building and releasing Orchestaff

## Community builds

Use Node 24, Xcode Command Line Tools, `npm ci`, `npm run build`, and `npm test` in a clean checkout. The public tree builds independently. `npm run package:mac` produces ad-hoc DMG and ZIP files under `dist/release`. macOS may require first-launch approval. The local installer and delayed installation helper refuse to replace an official app with a community build. To test another copy, use a separate installation folder and a throwaway `ORIN_USER_DATA` directory.

The **Community build** workflow runs on version tags and manual dispatch. It verifies Intel and Apple Silicon builds, launch, checksums and the application inventory. It has read-only repository permissions. Its Actions artifacts are for verification. Pushing a tag does not create a GitHub release with this workflow. Older commits may still have publishing workflows. Do not push new tags pointing to old workflows.

For a local inventory, substitute the directory for the desired architecture and run

```sh
node scripts/inventory.cjs community dist/release/mac/Orchestaff.app dist/release/community-inventory.json
```

The inventory records the package version, edition, ASAR SHA-256 digest, ASAR entries and app bundle paths. The build assembles core, Electron, Chromium, renderer and production dependency notices under Contents/Resources/Notices. The Standard Webhooks 1.1.1 npm package omits its library license. The fallback copy comes from [the upstream JavaScript library](https://github.com/standard-webhooks/standard-webhooks/blob/main/libraries/javascript/LICENSE). Review notices when updating dependencies.

## Official release ownership

Only the private packaging pipeline may assemble a combined release. It consumes a pinned commit of the public core. Public CI never checks out additional modules or receives distribution credentials. Keep private sources, staging directories and private inventories outside this checkout.

The official distributor owns the public GitHub release channel. Keep the public repository readable for the existing update checker. Official clients only offer releases with an accompanying `Orin-official.json` asset, even if a commercial service fails. This marker prevents channel mixups. It grants no access and cannot replace signature checks.

Before making an official release, verify both architectures, review the contents inventory, complete Developer ID signing and notarization, validate a clean install and upgrade, and check the staged release assets. Publish only verified installers, their checksums and the edition marker. Never publish a private inventory or source archive. No automatic official publication is enabled in this phase.

## Signing prerequisites

An Apple Developer Program membership and Developer ID Application certificate are needed. Store the App Store Connect API key outside source control. Provide `APPLE_API_KEY` (path to the .p8 file), `APPLE_API_KEY_ID` and `APPLE_API_ISSUER` only to the trusted signing job. The core's `npm run package:mac:release` invokes electron-builder with signing required. Running it from the public checkout still produces the community edition.

Check the actual signed application with

```sh
codesign --verify --deep --strict --verbose=2 dist/release/mac/Orchestaff.app
spctl --assess --type execute --verbose dist/release/mac/Orchestaff.app
xcrun stapler validate dist/release/mac/Orchestaff.app
```

Require an accepted notarized Developer ID result before distribution. An ad-hoc signature is only suitable for local build verification.

## Hardened runtime

Signed releases run with the hardened runtime. `build/entitlements.mac.plist` applies to the app and to every nested binary (`entitlements` and `entitlementsInherit` in `package.json`). It has electron-builder's three Electron defaults (`allow-jit`, `allow-unsigned-executable-memory`, `disable-library-validation`) and `com.apple.security.device.audio-input`. Voice input needs the audio entitlement: the main process asks for microphone access, and `Resources/orin-speech` records with `AVAudioEngine`. Without it, macOS denies the microphone to a hardened app. Speech recognition needs only its usage text. Orchestaff sends no Apple Events: `extract.js` runs `osascript -l JavaScript` only for PDFKit in its own process.

Check a hardened build without a certificate:

```sh
npm run build
npx electron-builder --mac dir --x64 --arm64 --publish never -c.mac.identity=- -c.directories.output=/tmp/orin-hardened
codesign --verify --deep --strict --verbose=2 /tmp/orin-hardened/mac-arm64/Orchestaff.app
codesign -d --entitlements - /tmp/orin-hardened/mac-arm64/Orchestaff.app/Contents/Resources/orin-speech
```

Each Mach-O file must show `flags=0x10000(runtime)` in `codesign -dv`. `orin-speech` and `orin-fn.node` are universal (x86_64 and arm64). The app binary and the `node-pty` prebuild that Orchestaff loads match the build architecture.

## Moving users from the ad-hoc build

The bundle id (`dev.orin.app`), the internal name (`Orin`), and the data folder (`~/Library/Application Support/Orin`) stay the same. Conversations, settings, automation files, and the secrets file move with no migration step. A new signature changes three things:

| What | What the user sees | What to tell them |
| --- | --- | --- |
| The "Orin Safe Storage" Keychain item that encrypts API keys and connector sign-ins | macOS asks once to let Orchestaff use the item | Choose **Always Allow**. If they denied it, Orchestaff shows a message: quit, open Orchestaff again, and allow it, or enter the keys again. The secrets file is never changed by a failed unlock. |
| Privacy permissions (microphone, speech recognition, Downloads, Documents, Desktop) | macOS asks again at first use | Allow them again. |
| CLI sign-ins (Claude Code, Codex, Copilot, Antigravity) | Nothing | The CLIs keep their own credentials. |

An ad-hoc signature changes at each build, so the local installer can show the same Keychain request after an update.

## Rollback

- **Local installer and in-app handoff:** `scripts/finish-install-mac.cjs` keeps the previous app as `/Applications/.orin-previous-<time>.app`. Only the newest backup stays. To roll back, quit Orchestaff, move `/Applications/Orchestaff.app` to the Trash, rename the backup to `Orchestaff.app`, and open it.
- **DMG installs:** install the previous release's DMG from GitHub Releases over the current app.
- **Data:** an older Orchestaff opens the same data folder while the conversation data version (`VERSION` in `electron/store.js`, now 2) is the same. It treats automation files from a newer version as read only and does not change or delete them. Execution records from a newer version are left unchanged.
- **Warning:** an Orchestaff that finds an unknown conversation data version renames `orin-data.json` to `orin-data.json.corrupt-<time>` and opens with no conversations. A rollback across a data version change therefore looks like data loss, although the file is kept. Before a release changes the data version, give the previous release a read-only path for the newer file, or tell users to keep the newer app.
- **Keychain:** after a rollback across a signing change, macOS can ask for the Keychain item again. The answer is the same as above.

## Release status

| Check | Status |
| --- | --- |
| Hardened runtime on every Mach-O file, entitlements on nested binaries, both architectures | Checked locally with an ad-hoc signature |
| Universal native helpers; per-architecture app binary and `node-pty` prebuild | Checked locally |
| Official update channel needs `Orin-official.json` | Covered by `test/desktop.test.js` |
| A saved key that the Keychain cannot unlock is kept and explained | Covered by `test/security-audit.test.js` |
| Launch and voice input under the hardened runtime | Not checked: needs a test Mac, because a launch can show Keychain and privacy prompts |
| Developer ID signing, notarization, stapling, Gatekeeper | Not checked: needs an Apple Developer Program membership |
| Upgrade from the ad-hoc build on a clean Mac | Not checked: needs a signed build |
