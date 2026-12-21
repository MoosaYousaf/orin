# Building and releasing Orin

## Community builds

Use Node 24, Xcode Command Line Tools, `npm ci`, `npm run build`, and `npm test` in a clean checkout. The public tree builds independently. `npm run package:mac` produces ad-hoc DMG and ZIP files under `dist/release`. macOS may require first-launch approval. The local installer and delayed installation helper refuse to replace an official app with a community build. To test another copy, use a separate installation folder and a throwaway `ORIN_USER_DATA` directory.

The **Community build** workflow runs on version tags and manual dispatch. It verifies Intel and Apple Silicon builds, launch, checksums and the application inventory. It has read-only repository permissions. Its Actions artifacts are for verification. Pushing a tag does not create a GitHub release with this workflow. Older commits may still have publishing workflows. Do not push new tags pointing to old workflows.

For a local inventory, substitute the directory for the desired architecture and run

```sh
node scripts/inventory.cjs community dist/release/mac/Orin.app dist/release/community-inventory.json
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
codesign --verify --deep --strict --verbose=2 dist/release/mac/Orin.app
spctl --assess --type execute --verbose dist/release/mac/Orin.app
xcrun stapler validate dist/release/mac/Orin.app
```

Require an accepted notarized Developer ID result before distribution. An ad-hoc signature is only suitable for local build verification.
