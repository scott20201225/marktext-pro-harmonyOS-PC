import { EventEmitter } from 'events'

export const isIPv4 = (input: string): boolean => {
  return /^(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/.test(input)
}

export class Socket extends EventEmitter {
  end() {
    this.emit('close')
    return this
  }
}

export class Server extends EventEmitter {
  unref() {
    return this
  }
  listen(_port?: number, _host?: string | (() => void), cb?: () => void) {
    const callback = typeof _host === 'function' ? _host : cb
    if (callback) setTimeout(callback, 0)
    return this
  }
  address() {
    return { port: 0, family: 'IPv4', address: '127.0.0.1' }
  }
  close(cb?: () => void) {
    if (cb) setTimeout(cb, 0)
    return this
  }
}

export const createServer = () => new Server()

export type AddressInfo = { port: number; family: string; address: string }

export default { isIPv4, createServer, Server, Socket }
