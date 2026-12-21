# MarkTextPro 鸿蒙 PC 版

[English](./README.md) | **简体中文**

**MarkTextPro 鸿蒙 PC 版** 是面向纯血鸿蒙 PC / 2in1 设备的 **本地优先开放目录 Markdown 编辑器与工作台**（基于 `openharmony-sig/electron` 构建为 `.hap` 应用），以真实目录树、代码库与外部独立文件的 Markdown 编辑为核心，并内置多种离线补充工作台能力。

> **系列整合说明**：原姊妹项目 **[MarkNotePro 鸿蒙 PC 版](https://github.com/scott20201225/marknote-pro-harmonyOS-PC)** 已于 **`v1.4.5` 封版归档**，后续维护与新功能迭代统一合并至本仓库；原工作区目录无需转换即可直接打开继续使用。

## 核心功能

- **核心能力**：开放目录 **Markdown** 编辑（所见即所得与源码模式、LaTeX 公式、Mermaid、Callouts、增强表格与独立文件直开）
- **补充文档与建模扩展**：内置 Draw.io、MindMap 思维导图、PDF 阅读批注与 KeePass（`.kdbx`）加密密码库
- **补充研发与运维工具**：内置密钥库关联 SSH / SFTP 终端与 GitHub Desktop 仓库管理工作流
- **补充效率套件**：支持鸿蒙 PC 剪贴板历史、截屏贴图与局域网跨设备传输（LAN Share / MarkShare）

## 下载与安装

可在 [GitHub Releases](https://github.com/scott20201225/marktext-pro-harmonyOS-PC/releases) 获取最新 `.hap` 安装包：

- **鸿蒙 PC 模拟器**：直接使用 `hdc install -r MarkTextPro-<version>-harmonyos-arm64-unsigned.hap` 安装调试。
- **鸿蒙 PC 真机（免上架内测）**：在华为开发者后台绑定真机 UDID 生成调试/发布证书，通过 DevEco Studio 自动签名或在 GitHub Actions Secrets 配置签名参数后，使用 `hdc install -r MarkTextPro-<version>-harmonyos-arm64-signed.hap` 安装。

## 本地构建步骤

```bash
# 1. 拉取鸿蒙 Electron arm64-v8a 运行时依赖（如本地尚未存在）
node scripts/ensure-electron-libs.mjs

# 2. 安装前端与主进程依赖并构建 HarmonyOS 资源包
cd desktop-app
pnpm install --ignore-scripts --frozen-lockfile
cd ..
node scripts/build-ohos.mjs --skip-hap

# 3. 打包 HAP
ohpm install --all
hvigorw assembleHap --mode module -p module=electron@default,web_engine@default -p product=default --no-daemon
```

## GitHub Actions Secrets 说明

- `DESKTOP_OAUTH_CLIENT_ID` / `DESKTOP_OAUTH_CLIENT_SECRET`：CI 构建期间注入 GitHub Desktop 模块的 OAuth 凭证。
- 可选自动签名 Secrets：`SIGNING_CERT`、`SIGNING_PROFILE`、`SIGNING_KEY`（分别为 `.cer`、`.p7b`、`.p12` 的 Base64 内容）及 `KEY_ALIAS`、`KEY_PASSWORD`、`KEYSTORE_PASSWORD`。
