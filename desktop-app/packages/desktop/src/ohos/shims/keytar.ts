import fs from 'fs'
import path from 'path'
import { app, safeStorage } from 'electron'

type CredentialStore = Record<string, Record<string, string>>

const getStorePath = (): string => {
  try {
    return path.join(app.getPath('userData'), 'ohos-keytar.json')
  } catch {
    return path.join('/tmp', 'marknotepro-keytar.json')
  }
}

const loadStore = (): CredentialStore => {
  try {
    const file = getStorePath()
    if (!fs.existsSync(file)) return {}
    const raw = fs.readFileSync(file, 'utf8')
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? (parsed as CredentialStore) : {}
  } catch {
    return {}
  }
}

const saveStore = (store: CredentialStore): void => {
  try {
    const file = getStorePath()
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify(store, null, 2), { encoding: 'utf8', mode: 0o600 })
  } catch {
    // Ignore storage failures in restricted sandbox
  }
}

const encodeSecret = (secret: string): string => {
  try {
    if (safeStorage?.isEncryptionAvailable?.()) {
      return `enc:${safeStorage.encryptString(secret).toString('base64')}`
    }
  } catch {
    // Fall back to base64
  }
  return `b64:${Buffer.from(secret, 'utf8').toString('base64')}`
}

const decodeSecret = (stored: string): string => {
  if (stored.startsWith('enc:')) {
    try {
      return safeStorage.decryptString(Buffer.from(stored.slice(4), 'base64'))
    } catch {
      return ''
    }
  }
  if (stored.startsWith('b64:')) {
    return Buffer.from(stored.slice(4), 'base64').toString('utf8')
  }
  return stored
}

export async function getPassword(service: string, account: string): Promise<string | null> {
  const store = loadStore()
  const raw = store[service]?.[account]
  return typeof raw === 'string' ? decodeSecret(raw) : null
}

export async function setPassword(service: string, account: string, password: string): Promise<void> {
  const store = loadStore()
  if (!store[service]) store[service] = {}
  store[service][account] = encodeSecret(password)
  saveStore(store)
}

export async function deletePassword(service: string, account: string): Promise<boolean> {
  const store = loadStore()
  if (!store[service] || !(account in store[service])) return false
  delete store[service][account]
  if (Object.keys(store[service]).length === 0) {
    delete store[service]
  }
  saveStore(store)
  return true
}

export async function findPassword(service: string): Promise<string | null> {
  const store = loadStore()
  const entries = store[service]
  if (!entries) return null
  const first = Object.values(entries)[0]
  return typeof first === 'string' ? decodeSecret(first) : null
}

export async function findCredentials(
  service: string
): Promise<Array<{ account: string; password: string }>> {
  const store = loadStore()
  const entries = store[service] || {}
  return Object.entries(entries).map(([account, val]) => ({
    account,
    password: decodeSecret(val)
  }))
}

export default {
  getPassword,
  setPassword,
  deletePassword,
  findPassword,
  findCredentials
}
