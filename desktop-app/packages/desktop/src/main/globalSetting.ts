import fs from 'fs'
import path from 'path'
import { app } from 'electron'

const resolveStaticDir = (): string => {
  const candidates = [
    path.join(app.isPackaged ? process.resourcesPath : app.getAppPath(), 'static'),
    path.join(process.resourcesPath || '', 'static'),
    path.join(app.getAppPath(), 'static'),
    path.join(path.dirname(app.getAppPath()), 'static')
  ]
  for (const dir of candidates) {
    if (dir && fs.existsSync(path.join(dir, 'preference.json'))) {
      return dir
    }
  }
  return candidates[0]
}

// Set `__static` path to static files in production / development depending on the environment
;(global as unknown as { __static: string }).__static = resolveStaticDir().replace(/\\/g, '\\\\')
