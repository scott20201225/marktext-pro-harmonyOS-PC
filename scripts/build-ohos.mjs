#!/usr/bin/env node
import { execSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import { createRequire } from 'module'
import { fileURLToPath } from 'url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const repoRoot = path.resolve(__dirname, '..')
const desktopAppRoot = path.join(repoRoot, 'desktop-app')
const desktopPkgDir = path.join(desktopAppRoot, 'packages', 'desktop')
const resRoot = path.join(repoRoot, 'web_engine', 'src', 'main', 'resources', 'resfile', 'resources')
const appTargetDir = path.join(resRoot, 'app')

const run = (cmd, cwd = repoRoot) => {
  console.log(`\n>>> ${cmd} (cwd=${cwd})`)
  execSync(cmd, {
    stdio: 'inherit',
    cwd,
    env: {
      ...process.env,
      PATH: `/Users/scottcheng/.local/bin:/Volumes/ThirdData/DevEcoStudio/DevEco-Studio.app/Contents/tools/node/bin:${process.env.PATH || ''}`
    }
  })
}

run('pnpm minify-locales', desktopAppRoot)
run('pnpm --filter marktextpro exec electron-vite build --config electron.vite.ohos.config.ts', desktopAppRoot)

fs.rmSync(appTargetDir, { recursive: true, force: true })
fs.mkdirSync(appTargetDir, { recursive: true })

for (const sub of ['main', 'preload', 'renderer']) {
  const srcSub = path.join(desktopPkgDir, 'out', sub)
  const dstSub = path.join(appTargetDir, sub)
  if (!fs.existsSync(srcSub)) {
    throw new Error(`Missing build output: ${srcSub}`)
  }
  fs.cpSync(srcSub, dstSub, { recursive: true })
}

const pkg = JSON.parse(fs.readFileSync(path.join(desktopPkgDir, 'package.json'), 'utf8'))
fs.writeFileSync(
  path.join(appTargetDir, 'package.json'),
  JSON.stringify(
    {
      name: pkg.name || 'marktextpro',
      version: pkg.version || '1.4.1',
      productName: 'MarkTextPro',
      description: pkg.description || 'MarkTextPro for HarmonyOS PC',
      main: 'main/index.js'
    },
    null,
    2
  ) + '\n',
  'utf8'
)

const reqFromDesktop = createRequire(path.join(desktopPkgDir, 'package.json'))
for (const depName of ['@xmldom/xmldom', 'ajv', 'ajv-formats']) {
  try {
    let pkgJsonPath
    try {
      pkgJsonPath = reqFromDesktop.resolve(`${depName}/package.json`)
    } catch {
      pkgJsonPath = path.join(desktopAppRoot, 'node_modules', depName, 'package.json')
    }
    const srcDep = path.dirname(pkgJsonPath)
    if (fs.existsSync(srcDep)) {
      const dstDep = path.join(appTargetDir, 'node_modules', depName)
      fs.mkdirSync(path.dirname(dstDep), { recursive: true })
      fs.cpSync(srcDep, dstDep, { recursive: true, dereference: true })
    }
  } catch {
    // Optional
  }
}

const syncFiltered = (src, dst, filterArgs = []) => {
  if (!fs.existsSync(src)) {
    console.warn(`Warning: missing optional resource dir ${src}`)
    return
  }
  fs.mkdirSync(dst, { recursive: true })
  const args = ['-a', '--delete', ...filterArgs.map((f) => `'${f}'`), `'${src}/'`, `'${dst}/'`]
  run(`rsync ${args.join(' ')}`, repoRoot)
}

syncFiltered(path.join(desktopPkgDir, 'static'), path.join(resRoot, 'static'), [
  '--exclude=bin/',
  '--exclude=icon.icns',
  '--exclude=icon.ico',
  '--exclude=icon.svg',
  '--include=locales/',
  '--include=locales/*/',
  '--include=locales/*.min.json',
  '--include=locales/**/*.min.json',
  '--exclude=locales/**'
])

syncFiltered(path.join(desktopPkgDir, 'src', 'drawioWebApp', 'drawio'), path.join(resRoot, 'drawio'), [
  '--exclude=js/diagramly/',
  '--exclude=js/grapheditor/',
  '--exclude=*.map'
])

const keepGgbLocales = ['en', 'zh', 'de', 'es', 'fr', 'ja', 'ko', 'nl', 'pt', 'tr']
syncFiltered(
  path.join(desktopPkgDir, 'src', 'geoGebraWebApp', 'webapp'),
  path.join(resRoot, 'geogebra'),
  [
    '--exclude=tablet3d/',
    '--exclude=web/',
    '--exclude=webSimple/',
    '--exclude=dev/',
    '--exclude=partners/',
    '--exclude=*Test*.html',
    '--exclude=*test*.html',
    '--exclude=assess.html',
    '--exclude=bugBisector.html',
    '--exclude=buttons.html',
    '--exclude=coords.json',
    '--exclude=evaluator.html',
    '--exclude=notes-bycs*.html',
    '--exclude=notes-murokdev.html',
    '--exclude=showcase.html',
    ...keepGgbLocales.map((l) => `--include=web3d/js/properties_keys_${l}*.js`),
    '--exclude=web3d/js/properties_keys_*.js'
  ]
)

syncFiltered(
  path.join(desktopPkgDir, 'src', 'mindMapWebApp', 'mind-map'),
  path.join(resRoot, 'mindmap'),
  [
    '--include=index.html',
    '--include=dist/',
    '--include=dist/***',
    '--exclude=dist/**/*.map',
    '--exclude=*'
  ]
)

syncFiltered(path.join(desktopPkgDir, 'src', 'pdfWebApp', 'pdfjs'), path.join(resRoot, 'pdfjs'), [
  '--exclude=*.map'
])

// githubDesktop/out-ohos (browser-targeted pure-JS bundle without macOS .node addons)
const staleGithubOut = path.join(resRoot, 'githubDesktop', 'out')
if (fs.existsSync(staleGithubOut)) {
  fs.rmSync(staleGithubOut, { recursive: true, force: true })
}
const ohosGithubBundleDir = path.join(desktopPkgDir, 'src', 'githubDesktop', 'out-ohos')
if (!fs.existsSync(path.join(ohosGithubBundleDir, 'index.html'))) {
  run('NODE_ENV=production RELEASE_CHANNEL=production CIRCLE_SHA1=marktextpro node --import tsx ./node_modules/webpack-cli/bin/cli.js --config src/githubDesktop/webpack.ohos.config.ts', desktopPkgDir)
}
syncFiltered(
  ohosGithubBundleDir,
  path.join(resRoot, 'githubDesktop', 'out-ohos'),
  ['--exclude=*.map']
)

// 5. Inject synchronous HarmonyOS parent iframe electron bridge into embedded web apps
const bridgeSnippet =
  '<script>(function(){if(!window.electron&&window.parent&&window.parent!==window&&window.parent.__ohosCreateFrameBridge){try{window.electron=window.parent.__ohosCreateFrameBridge(window);}catch(e){}}window.addEventListener("error",function(ev){try{window.electron&&window.electron.ipcRenderer&&window.electron.ipcRenderer.send("mt::ohos-view::log",{level:"error",message:"frame error: "+String((ev&&ev.message)||ev)});}catch(_){}});window.addEventListener("unhandledrejection",function(ev){try{window.electron&&window.electron.ipcRenderer&&window.electron.ipcRenderer.send("mt::ohos-view::log",{level:"error",message:"frame rejection: "+String((ev&&ev.reason)||ev)});}catch(_){}});})();</script>'
const embeddedHtmlFiles = [
  'drawio/index.html',
  'geogebra/calculator.html',
  'geogebra/3d.html',
  'geogebra/geometry.html',
  'geogebra/cas.html',
  'geogebra/scientific.html',
  'mindmap/index.html',
  'pdfjs/web/viewer.html',
  'githubDesktop/out-ohos/index.html'
]
for (const relPath of embeddedHtmlFiles) {
  const fullPath = path.join(resRoot, relPath)
  if (!fs.existsSync(fullPath)) continue
  const content = fs.readFileSync(fullPath, 'utf8')
  if (content.includes('__ohosCreateFrameBridge')) continue
  const patched = /<head[^>]*>/i.test(content)
    ? content.replace(/<head[^>]*>/i, (m) => `${m}\n${bridgeSnippet}`)
    : `${bridgeSnippet}\n${content}`
  fs.writeFileSync(fullPath, patched, 'utf8')
}

// 6. Polyfill ES2025 Map/WeakMap.getOrInsert*, Promise.try, Uint8Array.toBase64/fromBase64/toHex/fromHex, Math.sumPrecise, RegExp.escape for PDF.js 5.x on OHOS WebView
const es2025PolyfillCode =
  '/* __ohosEs2025PolyfillV2 */(function(){if(!Map.prototype.getOrInsert){Map.prototype.getOrInsert=function(k,v){if(this.has(k))return this.get(k);this.set(k,v);return v;};}if(!Map.prototype.getOrInsertComputed){Map.prototype.getOrInsertComputed=function(k,fn){if(this.has(k))return this.get(k);var v=fn(k);this.set(k,v);return v;};}if(typeof WeakMap!=="undefined"){if(!WeakMap.prototype.getOrInsert){WeakMap.prototype.getOrInsert=function(k,v){if(this.has(k))return this.get(k);this.set(k,v);return v;};}if(!WeakMap.prototype.getOrInsertComputed){WeakMap.prototype.getOrInsertComputed=function(k,fn){if(this.has(k))return this.get(k);var v=fn(k);this.set(k,v);return v;};}}if(typeof Promise.try!=="function"){Promise.try=function(fn){var args=[];for(var i=1;i<arguments.length;i++)args.push(arguments[i]);return new Promise(function(resolve){resolve(fn.apply(undefined,args));});};}if(!Uint8Array.prototype.toBase64){Uint8Array.prototype.toBase64=function(){var s="";for(var i=0;i<this.length;i++)s+=String.fromCharCode(this[i]);return btoa(s);};}if(!Uint8Array.fromBase64){Uint8Array.fromBase64=function(b64){var clean=String(b64).replace(/\\s+/g,"").replace(/-/g,"+").replace(/_/g,"/");var bin=atob(clean);var out=new Uint8Array(bin.length);for(var i=0;i<bin.length;i++)out[i]=bin.charCodeAt(i);return out;};}if(!Uint8Array.prototype.toHex){Uint8Array.prototype.toHex=function(){var h="";for(var i=0;i<this.length;i++)h+=(this[i]<16?"0":"")+this[i].toString(16);return h;};}if(!Uint8Array.fromHex){Uint8Array.fromHex=function(s){var str=String(s);var out=new Uint8Array(str.length>>>1);for(var i=0;i<out.length;i++)out[i]=parseInt(str.slice(i*2,i*2+2),16);return out;};}if(typeof Math.sumPrecise!=="function"){Math.sumPrecise=function(it){var t=0;for(var x of it)t+=x;return t;};}if(typeof RegExp.escape!=="function"){RegExp.escape=function(s){return String(s).replace(/[\\\\^$.*+?()[\\]{}|\\/-]/g,"\\\\$&");};}})();'
const pdfViewerHtmlPath = path.join(resRoot, 'pdfjs', 'web', 'viewer.html')
if (fs.existsSync(pdfViewerHtmlPath)) {
  let html = fs.readFileSync(pdfViewerHtmlPath, 'utf8')
  html = html.replace(/<script>\/\* __ohosEs2025Polyfill \*\/[\s\S]*?<\/script>\n?/g, '')
  if (!html.includes('__ohosEs2025PolyfillV2')) {
    const tag = `<script>${es2025PolyfillCode}</script>`
    const patchedHtml = /<head[^>]*>/i.test(html)
      ? html.replace(/<head[^>]*>/i, (m) => `${m}\n${tag}`)
      : `${tag}\n${html}`
    fs.writeFileSync(pdfViewerHtmlPath, patchedHtml, 'utf8')
  }
}
const pdfWorkerPath = path.join(resRoot, 'pdfjs', 'build', 'pdf.worker.mjs')
if (fs.existsSync(pdfWorkerPath)) {
  let workerSrc = fs.readFileSync(pdfWorkerPath, 'utf8')
  workerSrc = workerSrc.replace(/^\/\* __ohosEs2025Polyfill \*\/[^\n]*\n?/g, '')
  if (!workerSrc.includes('__ohosEs2025PolyfillV2')) {
    fs.writeFileSync(pdfWorkerPath, `${es2025PolyfillCode}\n${workerSrc}`, 'utf8')
  }
}

console.log('\n[build-ohos] MarkTextPro HarmonyOS resources synced to:', resRoot)
