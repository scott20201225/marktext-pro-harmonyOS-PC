import { EventEmitter } from 'events'
import { Buffer } from 'buffer'

export class Stream extends EventEmitter {
  pipe<T extends NodeJS.WritableStream>(dest: T): T {
    this.on('data', chunk => {
      dest.write(chunk)
    })
    this.on('end', () => {
      dest.end()
    })
    this.on('error', err => {
      dest.emit?.('error', err)
    })
    return dest
  }
}

export class Readable extends Stream {
  push(chunk: unknown) {
    if (chunk === null) {
      this.emit('end')
    } else {
      this.emit('data', chunk)
    }
    return true
  }
  destroy() {
    this.emit('close')
    return this
  }
}

export class Writable extends Stream {
  write(chunk: unknown, encoding?: unknown, cb?: () => void): boolean {
    const callback = typeof encoding === 'function' ? (encoding as () => void) : cb
    if (callback) callback()
    return Boolean(chunk !== undefined)
  }
  end(chunk?: unknown, encoding?: unknown, cb?: () => void) {
    if (typeof chunk === 'function') {
      chunk()
    } else if (chunk !== undefined) {
      this.write(chunk, encoding, typeof encoding === 'function' ? (encoding as () => void) : cb)
    }
    this.emit('finish')
    this.emit('close')
    return this
  }
  destroy() {
    this.emit('close')
    return this
  }
}

export interface TransformOptions {
  autoDestroy?: boolean
  emitClose?: boolean
  encoding?: BufferEncoding
  decodeStrings?: boolean
  objectMode?: boolean
  transform?: (
    chunk: Buffer,
    encoding: string,
    callback: (error?: Error | null, data?: unknown) => void
  ) => void
  flush?: (callback: (error?: Error | null, data?: unknown) => void) => void
}

export class Transform extends Stream {
  private readonly _transformFn?: TransformOptions['transform']
  private readonly _flushFn?: TransformOptions['flush']

  constructor(opts: TransformOptions = {}) {
    super()
    this._transformFn = opts.transform
    this._flushFn = opts.flush
  }

  push(chunk: unknown): boolean {
    if (chunk === null) {
      this.emit('end')
    } else {
      this.emit('data', chunk)
    }
    return true
  }

  write(chunk: unknown, encoding?: BufferEncoding | (() => void), cb?: () => void): boolean {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), typeof encoding === 'string' ? encoding : 'utf8')
    const callback = typeof encoding === 'function' ? encoding : cb
    if (this._transformFn) {
      this._transformFn(buf, 'buffer', (err, data) => {
        if (err) this.emit('error', err)
        else if (data !== undefined && data !== null) this.emit('data', data)
        if (callback) callback()
      })
    } else {
      this.emit('data', buf)
      if (callback) callback()
    }
    return true
  }

  end(chunk?: unknown, encoding?: BufferEncoding | (() => void), cb?: () => void) {
    if (chunk !== undefined && typeof chunk !== 'function') {
      this.write(chunk, encoding)
    }
    const done = () => {
      this.emit('end')
      this.emit('finish')
      this.emit('close')
      if (typeof chunk === 'function') chunk()
      else if (typeof encoding === 'function') encoding()
      else if (cb) cb()
    }
    if (this._flushFn) {
      this._flushFn((err, data) => {
        if (err) this.emit('error', err)
        else if (data !== undefined && data !== null) this.emit('data', data)
        done()
      })
    } else {
      done()
    }
    return this
  }

  destroy() {
    this.emit('close')
    return this
  }
}

export class PassThrough extends Transform {}

export default {
  Stream,
  Readable,
  Writable,
  Transform,
  PassThrough
}
