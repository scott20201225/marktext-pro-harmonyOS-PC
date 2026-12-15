import { getOhosOsInfo } from './nodeBridgeClient'

export const EOL = '\n'
export const homedir = (): string => getOhosOsInfo().homedir
export const tmpdir = (): string => getOhosOsInfo().tmpdir
export const platform = (): string => getOhosOsInfo().platform
export const arch = (): string => getOhosOsInfo().arch
export const release = (): string => getOhosOsInfo().release
export const hostname = (): string => getOhosOsInfo().hostname
export const type = (): string => getOhosOsInfo().type
export const cpus = () => [{ model: 'HarmonyOS Virtual CPU', speed: 2400, times: { user: 0, nice: 0, sys: 0, idle: 0, irq: 0 } }]
export const userInfo = () => ({ username: getOhosOsInfo().env.USER || 'currentUser', uid: 1000, gid: 1000, shell: '/bin/sh', homedir: homedir() })

export default {
  EOL,
  homedir,
  tmpdir,
  platform,
  arch,
  release,
  hostname,
  type,
  cpus,
  userInfo
}
