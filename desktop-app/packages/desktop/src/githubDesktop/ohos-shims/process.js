let listeners = {}
let initialized = false

const processShim = {
  platform: 'linux',
  arch: 'arm64',
  version: 'v20.19.0',
  versions: { node: '20.19.0', chrome: '132.0.0.0', electron: '34.0.0' },
  env: {},
  argv: ['marktextpro'],
  pid: 1001,
  ppid: 1,
  resourcesPath: '',
  execPath: '/data/app/marktextpro',
  cwd: function () {
    hydrate()
    return String(processShim.env.HOME || '/')
  },
  chdir: function () {},
  nextTick: function (cb) {
    const args = Array.prototype.slice.call(arguments, 1)
    queueMicrotask(function () {
      cb.apply(null, args)
    })
  },
  hrtime: Object.assign(
    function (prev) {
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now()
      const sec = Math.floor(now / 1000)
      const nsec = Math.floor((now % 1000) * 1e6)
      if (!prev) return [sec, nsec]
      let dSec = sec - prev[0]
      let dNsec = nsec - prev[1]
      if (dNsec < 0) {
        dSec--
        dNsec += 1e9
      }
      return [dSec, dNsec]
    },
    {
      bigint: function () {
        const now = typeof performance !== 'undefined' ? performance.now() : Date.now()
        return BigInt(Math.floor(now * 1e6))
      }
    }
  ),
  on: function (ev, fn) {
    ;(listeners[ev] = listeners[ev] || []).push(fn)
    return processShim
  },
  once: function (ev, fn) {
    const wrap = function () {
      processShim.removeListener(ev, wrap)
      fn.apply(null, arguments)
    }
    return processShim.on(ev, wrap)
  },
  off: function (ev, fn) {
    return processShim.removeListener(ev, fn)
  },
  removeListener: function (ev, fn) {
    if (listeners[ev]) listeners[ev] = listeners[ev].filter(function (f) { return f !== fn })
    return processShim
  },
  emit: function (ev) {
    const args = Array.prototype.slice.call(arguments, 1)
    ;(listeners[ev] || []).forEach(function (fn) {
      try { fn.apply(null, args) } catch (_) {}
    })
    return true
  },
  getSystemVersion: function () {
    return '5.10.0'
  },
  binding: function () {
    return {}
  }
}

function hydrate() {
  if (initialized) return
  initialized = true
  try {
    const w = typeof window !== 'undefined' ? window : null
    if (!w) return
    if (!w.electron && w.parent && typeof w.parent.__ohosCreateFrameBridge === 'function') {
      w.electron = w.parent.__ohosCreateFrameBridge(w)
    }
    const ipc = w.electron && w.electron.ipcRenderer
    if (ipc && typeof ipc.sendSync === 'function') {
      const info = ipc.sendSync('mt::ohos-os::info')
      if (info && typeof info === 'object') {
        if (info.platform) processShim.platform = info.platform
        if (info.arch) processShim.arch = info.arch
        if (info.resourcesPath) processShim.resourcesPath = info.resourcesPath
        if (info.env) Object.assign(processShim.env, info.env)
      }
    }
  } catch (_) {}
}

hydrate()

try {
  if (typeof window !== 'undefined' && window.location && typeof window.location.href === 'string') {
    const href = window.location.href
    const dir = href.startsWith('file://')
      ? decodeURIComponent(href.replace(/^file:\/\//, '').replace(/[^/]*$/, '').replace(/\/$/, '')) || '/'
      : '/'
    globalThis.__OHOS_APP_DIRNAME__ = dir
  } else {
    globalThis.__OHOS_APP_DIRNAME__ = '/'
  }
} catch (_) {
  globalThis.__OHOS_APP_DIRNAME__ = '/'
}

if (typeof globalThis.setImmediate !== 'function') {
  globalThis.setImmediate = function (fn) {
    const args = Array.prototype.slice.call(arguments, 1)
    return globalThis.setTimeout.apply(globalThis, [fn, 0].concat(args))
  }
}
if (typeof globalThis.clearImmediate !== 'function') {
  globalThis.clearImmediate = function (id) {
    return globalThis.clearTimeout(id)
  }
}

module.exports = processShim
