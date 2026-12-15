import { invokeIpc } from './nodeBridgeClient'

export const getPassword = (service: string, account: string): Promise<string | null> =>
  invokeIpc<string | null>('mt::github-desktop::keytar-get-password', service, account)

export const setPassword = (service: string, account: string, password: string): Promise<void> =>
  invokeIpc<boolean>('mt::github-desktop::keytar-set-password', service, account, password).then(() => undefined)

export const deletePassword = (service: string, account: string): Promise<boolean> =>
  invokeIpc<boolean>('mt::github-desktop::keytar-delete-password', service, account)

export const findCredentials = async () => []
export const findPassword = async () => null

export default {
  getPassword,
  setPassword,
  deletePassword,
  findCredentials,
  findPassword
}
