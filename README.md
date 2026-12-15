# MarkTextPro for HarmonyOS PC

English | [简体中文](./README-CN.md)

**MarkTextPro HarmonyOS PC** is the native HarmonyOS PC / 2in1 edition of MarkTextPro, built on top of `openharmony-sig/electron` and bundled as a HarmonyOS `.hap` application.

## Features

- Markdown WYSIWYG & Source Mode editing
- Embedded Draw.io, GeoGebra, MindMap, PDF, and KeePass (`.kdbx`) viewers/editors
- Built-in SSH / SFTP terminal
- Integrated GitHub Desktop workflow
- HarmonyOS PC clipboard history, in-app capture & pin window, and LAN / MarkShare cross-device transfer

## Releases & Installation

Download the latest `.hap` package from [GitHub Releases](https://github.com/scott20201225/marktext-pro-harmonyOS-PC/releases).

- **Emulator**: Install unsigned or signed `.hap` via `hdc install -r MarkTextPro-<version>-harmonyos-arm64-unsigned.hap`.
- **Real HarmonyOS PC**: Sign the `.hap` with your Huawei Developer debug/release certificate & device UDID provisioning profile (or configure signing secrets in GitHub Actions), then install via `hdc install -r MarkTextPro-<version>-harmonyos-arm64-signed.hap`.

## Local Build

```bash
# 1. Restore prebuilt HarmonyOS Electron arm64-v8a runtime libraries (if not present)
node scripts/ensure-electron-libs.mjs

# 2. Install desktop JS dependencies and build HarmonyOS web/main bundles
cd desktop-app
pnpm install --ignore-scripts --frozen-lockfile
cd ..
node scripts/build-ohos.mjs --skip-hap

# 3. Assemble HAP
ohpm install --all
hvigorw assembleHap --mode module -p module=electron@default,web_engine@default -p product=default --no-daemon
```

## CI/CD Secrets

- `DESKTOP_OAUTH_CLIENT_ID` / `DESKTOP_OAUTH_CLIENT_SECRET`: GitHub OAuth credentials injected into the GitHub Desktop module during CI build.
- Optional HAP signing secrets: `SIGNING_CERT`, `SIGNING_PROFILE`, `SIGNING_KEY` (base64-encoded `.cer`, `.p7b`, `.p12`), plus `KEY_ALIAS`, `KEY_PASSWORD`, `KEYSTORE_PASSWORD`.
