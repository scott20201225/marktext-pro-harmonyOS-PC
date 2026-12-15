import EventEmitter from 'events'

class OhosAutoUpdater extends EventEmitter {
  public autoDownload = false
  public autoInstallOnAppQuit = false

  async checkForUpdates(): Promise<null> {
    return null
  }

  async checkForUpdatesAndNotify(): Promise<null> {
    return null
  }

  async downloadUpdate(): Promise<string[]> {
    return []
  }

  quitAndInstall(): void {
    // No-op on HarmonyOS
  }

  setFeedURL(): void {
    // No-op on HarmonyOS
  }
}

export const autoUpdater = new OhosAutoUpdater()
export default { autoUpdater }
