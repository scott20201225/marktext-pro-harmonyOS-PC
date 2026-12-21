# MarkTextPro for HarmonyOS PC

**English** | [简体中文](./README-CN.md)

**MarkTextPro for HarmonyOS PC** is a **local-first open-filesystem Markdown editor &amp; workbench** tailored for HarmonyOS PC / 2in1 devices (built on `openharmony-sig/electron` and packaged as a `.hap` app), centered on Markdown editing across real folders, repositories, and standalone files with complementary offline tools built in.

> **Product Consolidation**: Its former sibling **[MarkNotePro for HarmonyOS PC](https://github.com/scott20201225/marknote-pro-harmonyOS-PC)** concluded active development at **`v1.4.5` (Archived)** and has been unified into **MarkTextPro for HarmonyOS PC**. Existing MarkNotePro folders can be opened directly here with zero conversion.

## Features

- **Primary**: Open-filesystem **Markdown** editor (WYSIWYG &amp; Source Mode, LaTeX math, Mermaid, Callouts, enhanced tables &amp; standalone file support)
- **Complementary Document Extensions**: Embedded Draw.io, MindMap, PDF annotator, and KeePass (`.kdbx`) encrypted vault
- **Complementary Dev &amp; Ops Tools**: Vault-backed SSH / SFTP terminal and integrated GitHub Desktop workflow
- **Complementary Efficiency Tools**: HarmonyOS PC clipboard history, in-app capture &amp; pin window, and LAN / MarkShare cross-device transfer

## Releases &amp; Installation

Download the latest `.hap` package from [GitHub Releases](https://github.com/scott20201225/marktext-pro-harmonyOS-PC/releases).

- **Emulator**: Install unsigned or signed `.hap` via `hdc install -r MarkTextPro-<version>-harmonyos-arm64-unsigned.hap`.
- **Real HarmonyOS PC**: Sign the `.hap` with your Huawei Developer debug/release certificate &amp; device UDID provisioning profile (or configure signing secrets in GitHub Actions), then install via `hdc install -r MarkTextPro-<version>-harmonyos-arm64-signed.hap`.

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
