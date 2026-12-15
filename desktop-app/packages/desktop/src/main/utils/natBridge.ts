import http from 'http'
import net from 'net'
import os from 'os'
import { isHarmonyOS } from '../../ohos/ohosWebViewShim'

export const QEMU_NAT_GUEST_IP = '10.0.2.15'
export const QEMU_NAT_HOST_IP = '10.0.2.2'

/**
 * Returns true when running on HarmonyOS inside QEMU user-mode NAT
 * where the sole non-loopback IPv4 interface is 10.0.2.15.
 * Real HarmonyOS PCs on LAN/Wi-Fi are unaffected and return false.
 */
export function isQemuNatEnvironment(): boolean {
  if (!isHarmonyOS()) return false
  const interfaces = os.networkInterfaces()
  const nonInternalIps: string[] = []
  for (const entries of Object.values(interfaces)) {
    if (!entries) continue
    for (const info of entries) {
      if (info.family === 'IPv4' && !info.internal) {
        nonInternalIps.push(info.address)
      }
    }
  }
  return nonInternalIps.length === 1 && nonInternalIps[0] === QEMU_NAT_GUEST_IP
}

/**
 * Lightweight TCP connect probe used to check whether a port on 10.0.2.2 is listening.
 */
export function probeTcpPort(host: string, port: number, timeoutMs = 400): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port })
    let settled = false
    const finish = (ok: boolean): void => {
      if (settled) return
      settled = true
      socket.destroy()
      resolve(ok)
    }
    socket.setTimeout(timeoutMs)
    socket.once('connect', () => finish(true))
    socket.once('timeout', () => finish(false))
    socket.once('error', () => finish(false))
  })
}

export function httpJsonGet<T>(host: string, port: number, path: string, timeoutMs = 1500): Promise<T | null> {
  return new Promise((resolve) => {
    const req = http.get(
      { host, port, path, timeout: timeoutMs },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume()
          resolve(null)
          return
        }
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('end', () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')) as T)
          } catch {
            resolve(null)
          }
        })
      }
    )
    req.on('timeout', () => {
      req.destroy()
      resolve(null)
    })
    req.on('error', () => resolve(null))
  })
}

export function httpJsonPost<T>(
  host: string,
  port: number,
  path: string,
  body: unknown,
  timeoutMs = 2000
): Promise<T | null> {
  return new Promise((resolve) => {
    const data = Buffer.from(JSON.stringify(body), 'utf8')
    const req = http.request(
      {
        host,
        port,
        path,
        method: 'POST',
        timeout: timeoutMs,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': data.length
        }
      },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume()
          resolve(null)
          return
        }
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('end', () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')) as T)
          } catch {
            resolve(null)
          }
        })
      }
    )
    req.on('timeout', () => {
      req.destroy()
      resolve(null)
    })
    req.on('error', () => resolve(null))
    req.write(data)
    req.end()
  })
}
