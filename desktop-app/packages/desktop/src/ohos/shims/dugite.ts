import fs from 'fs'
import path from 'path'
import { spawn } from 'child_process'

const GIT_CANDIDATES = ['/usr/bin/git', '/bin/git', '/usr/local/bin/git']

export function resolveGitExecPath(): string {
  for (const candidate of GIT_CANDIDATES) {
    if (fs.existsSync(candidate)) return candidate
  }
  return 'git'
}

export function resolveEmbeddedGitDir(): string {
  return path.dirname(resolveGitExecPath())
}

export interface IGitResult {
  stdout: string
  stderr: string
  exitCode: number | null
}

export const GitProcess = {
  exec(
    args: string[],
    pathArg: string,
    options?: { env?: Record<string, string | undefined>; stdin?: string }
  ): Promise<IGitResult> {
    return new Promise((resolve) => {
      const git = resolveGitExecPath()
      try {
        const child = spawn(git, args, {
          cwd: pathArg,
          env: { ...process.env, ...(options?.env || {}) },
          stdio: ['pipe', 'pipe', 'pipe']
        })
        let stdout = ''
        let stderr = ''
        child.stdout?.on('data', (d) => {
          stdout += d.toString()
        })
        child.stderr?.on('data', (d) => {
          stderr += d.toString()
        })
        if (options?.stdin) {
          child.stdin?.write(options.stdin)
        }
        child.stdin?.end()
        child.on('error', (err) => {
          resolve({ stdout: '', stderr: err.message, exitCode: 127 })
        })
        child.on('close', (code) => {
          resolve({ stdout, stderr, exitCode: code })
        })
      } catch (err) {
        resolve({ stdout: '', stderr: err instanceof Error ? err.message : String(err), exitCode: 127 })
      }
    })
  },
  spawn(args: string[], pathArg: string, options?: { env?: Record<string, string | undefined> }) {
    return spawn(resolveGitExecPath(), args, {
      cwd: pathArg,
      env: { ...process.env, ...(options?.env || {}) }
    })
  }
}

export default {
  resolveGitExecPath,
  resolveEmbeddedGitDir,
  GitProcess
}
