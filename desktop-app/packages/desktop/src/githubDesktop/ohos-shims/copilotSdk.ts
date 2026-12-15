export class CopilotClient {
  async start() { return undefined }
  async stop() { return undefined }
  async createSession() {
    throw new Error('Copilot SDK is unavailable in HarmonyOS sandbox')
  }
}
export const approveAll = () => true
export type CopilotSession = unknown
export type SessionEvent = unknown
export default { CopilotClient, approveAll }
