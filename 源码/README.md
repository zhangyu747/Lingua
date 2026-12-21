# Lingua

Lingua is a Windows desktop translation client for Deadlock, based on BabelTower. See LICENSE and LICENSE_NOTICE.md for the license, project origin and contributor attribution.

The source, example configuration and reviewed installer recipe do not include credentials or a real user profile. Install the Windows x64 package or build from these sources. A local installation and a real game's plugin are separate: close the game, open the desktop app, and preview changes in the plugin management panel.

When the original plugin number is reserved or occupied, Repair previews a new free number and preserves other packages. It will not proceed when paths, file identities, game state or internal VPK resources cannot be verified.

## Build inputs

Use the locked versions in desktop/package-lock.json and desktop/src-tauri/Cargo.lock, a Windows x64 MSVC toolchain, NSIS, and the vendor Node runtime and WebView2 bootstrapper. The installer recipe takes the verified application/runtime files in installer/payload, the approved bootstrapper in release-tools, and writes the package to out. The bundled VPK in release-assets is the reviewed template for the provided VPK tools. No personal configuration, certificates or signing key are needed to compile.

Version 1.2.1 supports custom install paths and relocation from Preferences. ZIP and installer SHA-256 checksums verify artifact identity; they are not code-signing signatures.

Bundled Node.js 26.15.1 contains the upstream fix for CVE-2026-143945. Before rebuilding the installer, validate the portable Windows x64 runtime with installer/verify-node.ps1 and the pinned installer/node-runtime.json. The app version is 1.2.1. This first-party installer is not signed; only the bundled upstream Node executable carries the verified OpenJS signature.
