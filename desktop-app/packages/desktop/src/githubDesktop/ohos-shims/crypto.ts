import { Buffer } from 'buffer'
import {
  BridgeResult,
  decodeIpcBufferOrString,
  encodeDataForIpc,
  sendSyncIpc,
  unwrapBridgeResult
} from './nodeBridgeClient'

export const randomBytes = (size: number): Buffer => {
  try {
    const b64 = sendSyncIpc<string>('mt::ohos-crypto::random-bytes', size)
    return Buffer.from(b64, 'base64')
  } catch {
    const arr = new Uint8Array(Math.max(0, size))
    globalThis.crypto.getRandomValues(arr)
    return Buffer.from(arr)
  }
}

export const createHash = (algorithm: string) => {
  const chunks: Array<unknown> = []
  const api = {
    update(data: string | Uint8Array | Buffer) {
      chunks.push(encodeDataForIpc(data))
      return api
    },
    digest(encoding?: 'hex' | 'base64' | 'latin1' | 'utf8') {
      const res = sendSyncIpc<BridgeResult<unknown>>('mt::ohos-crypto::hash', {
        algorithm,
        chunks,
        encoding: encoding ?? null
      })
      const val = unwrapBridgeResult(res)
      if (encoding) return String(val)
      const decoded = decodeIpcBufferOrString(val)
      return Buffer.isBuffer(decoded) ? decoded : Buffer.from(decoded)
    }
  }
  return api
}

export const randomUUID = (): string => {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID()
  }
  const bytes = randomBytes(16)
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = bytes.toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

export default {
  randomBytes,
  createHash,
  randomUUID
}
