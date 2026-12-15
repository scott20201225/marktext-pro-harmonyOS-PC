/*
 * Copyright (c) 2023-2025 Haitai FangYuan Co., Ltd.
 * Redistribution and use in source and binary forms, with or without modification,
 * are permitted provided that the following conditions are met:
 *
 * 1. Redistributions of source code must retain the above copyright notice, this list of
 *    conditions and the following disclaimer.
 *
 * 2. Redistributions in binary form must reproduce the above copyright notice, this list
 *    of conditions and the following disclaimer in the documentation and/or other materials
 *    provided with the distribution.
 *
 * 3. Neither the name of the copyright holder nor the names of its contributors may be used
 *    to endorse or promote products derived from this software without specific prior written
 *    permission.
 *
 * THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
 * "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO,
 * THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR
 * PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS
 * BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL,
 * EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO,
 * PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS;
 * OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY,
 * WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR
 * OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF
 * ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
 */

import window from '@ohos.window';
import Want from '@ohos.app.ability.Want';
import AbilityConstant from '@ohos.app.ability.AbilityConstant';
import { Configuration } from '@ohos.app.ability.Configuration';
import { abilityAccessCtrl, bundleManager } from '@kit.AbilityKit';
import fs from '@ohos.file.fs';
import { screenshot } from '@kit.ArkUI';
import { image } from '@kit.ImageKit';
import { hilog } from '@kit.PerformanceAnalysisKit';

import { WebAbility } from 'web_engine';

interface ScreenCaptureRequest {
  id?: string;
  mode?: string;
}

export default class EntryAbility extends WebAbility {
  private screenWatcher: fs.Watcher | undefined = undefined;
  private isHandlingScreenReq: boolean = false;
  private lastHandledReqId: string = '';

  private writeScreenJson(filesDir: string, payload: Record<string, Object>): void {
    const tmpPath = `${filesDir}/ohos-screen-res.json.tmp`;
    const finalPath = `${filesDir}/ohos-screen-res.json`;
    try {
      const f = fs.openSync(tmpPath, fs.OpenMode.CREATE | fs.OpenMode.WRITE_ONLY | fs.OpenMode.TRUNC);
      try {
        fs.writeSync(f.fd, JSON.stringify(payload));
      } finally {
        fs.closeSync(f);
      }
      fs.renameSync(tmpPath, finalPath);
    } catch (e) {
      hilog.error(0x0000, 'MarkTextScreen', `writeScreenJson failed: ${JSON.stringify(e)}`);
    }
  }

  private async ensureCustomScreenCapturePermission(): Promise<boolean> {
    try {
      const bundleInfo = bundleManager.getBundleInfoForSelfSync(
        bundleManager.BundleFlag.GET_BUNDLE_INFO_WITH_APPLICATION
      );
      const tokenId = bundleInfo.appInfo.accessTokenId;
      const atManager = abilityAccessCtrl.createAtManager();
      const status = atManager.checkAccessTokenSync(tokenId, 'ohos.permission.CUSTOM_SCREEN_CAPTURE');
      if (status === abilityAccessCtrl.GrantStatus.PERMISSION_GRANTED) {
        return true;
      }
      const reqResult = await atManager.requestPermissionsFromUser(
        this.context,
        ['ohos.permission.CUSTOM_SCREEN_CAPTURE']
      );
      hilog.info(
        0x0000,
        'MarkTextScreen',
        `requestPermissionsFromUser(CUSTOM_SCREEN_CAPTURE) => ${JSON.stringify(reqResult)}`
      );
      const granted = reqResult.authResults.length > 0 && reqResult.authResults[0] === 0;
      if (granted && reqResult.dialogShownResults && reqResult.dialogShownResults[0]) {
        await new Promise<void>((resolve) => setTimeout(resolve, 260));
      }
      return granted;
    } catch (e) {
      hilog.error(0x0000, 'MarkTextScreen', `ensureCustomScreenCapturePermission err: ${JSON.stringify(e)}`);
      return false;
    }
  }

  private async handleScreenCaptureRequest(filesDir: string): Promise<void> {
    const reqPath = `${filesDir}/ohos-screen-req.json`;
    if (this.isHandlingScreenReq) {
      return;
    }
    try {
      if (!fs.accessSync(reqPath)) {
        return;
      }
    } catch (_) {
      return;
    }

    let raw = '';
    try {
      raw = fs.readTextSync(reqPath);
    } catch (_) {
      return;
    }
    let req: ScreenCaptureRequest = {};
    try {
      req = JSON.parse(raw) as ScreenCaptureRequest;
    } catch (_) {
      return;
    }
    const reqId = req.id || String(Date.now());
    if (reqId === this.lastHandledReqId) {
      return;
    }
    this.lastHandledReqId = reqId;
    this.isHandlingScreenReq = true;
    const mode = req.mode || 'pick';
    try {
      fs.unlinkSync(reqPath);
    } catch (_) {}

    hilog.info(0x0000, 'MarkTextScreen', `Handling screen capture req id=${reqId} mode=${mode}`);
    try {
      let pixelMap: image.PixelMap;
      let pickRect: screenshot.Rect | undefined = undefined;
      if (mode === 'capture') {
        const permOk = await this.ensureCustomScreenCapturePermission();
        if (!permOk) {
          throw new Error('CUSTOM_SCREEN_CAPTURE_DENIED');
        }
        pixelMap = await screenshot.capture();
      } else {
        const pickInfo = await screenshot.pick();
        pixelMap = pickInfo.pixelMap;
        pickRect = pickInfo.pickRect;
      }
      const info = pixelMap.getImageInfoSync();
      const packer = image.createImagePacker();
      const pngBuf = await packer.packToData(pixelMap, { format: 'image/png', quality: 100 });
      try {
        packer.release();
      } catch (_) {}
      try {
        pixelMap.release();
      } catch (_) {}

      const pngTmp = `${filesDir}/ohos-screen-res.png.tmp`;
      const pngFinal = `${filesDir}/ohos-screen-res.png`;
      const pf = fs.openSync(pngTmp, fs.OpenMode.CREATE | fs.OpenMode.WRITE_ONLY | fs.OpenMode.TRUNC);
      try {
        fs.writeSync(pf.fd, pngBuf);
      } finally {
        fs.closeSync(pf);
      }
      fs.renameSync(pngTmp, pngFinal);

      const result: Record<string, Object> = {
        'id': reqId,
        'ok': true,
        'mode': mode,
        'width': info.size.width,
        'height': info.size.height,
        'pngPath': pngFinal
      };
      if (pickRect) {
        result['pickRect'] = pickRect as Object;
      }
      this.writeScreenJson(filesDir, result);
      hilog.info(0x0000, 'MarkTextScreen', `Success mode=${mode} size=${info.size.width}x${info.size.height}`);
    } catch (err) {
      const e = err as Record<string, Object>;
      hilog.error(0x0000, 'MarkTextScreen', `Failed mode=${mode}: ${JSON.stringify(err)}`);
      this.writeScreenJson(filesDir, {
        'id': reqId,
        'ok': false,
        'mode': mode,
        'code': (e && e['code'] !== undefined) ? e['code'] : -1,
        'message': (e && e['message'] !== undefined) ? String(e['message']) : JSON.stringify(err)
      });
    } finally {
      this.isHandlingScreenReq = false;
    }
  }

  private startScreenCaptureWatcher(): void {
    if (this.screenWatcher) {
      return;
    }
    const filesDir = this.context.getApplicationContext()?.filesDir || this.context.filesDir;
    if (!filesDir) {
      return;
    }
    try {
      // IN_CLOSE_WRITE (0x8) | IN_MOVED_TO (0x80) | IN_CREATE (0x100)
      this.screenWatcher = fs.createWatcher(filesDir, 0x8 | 0x80 | 0x100, (event) => {
        if (event.fileName && event.fileName.endsWith('ohos-screen-req.json')) {
          this.handleScreenCaptureRequest(filesDir);
        }
      });
      this.screenWatcher.start();
      hilog.info(0x0000, 'MarkTextScreen', `Started watcher on ${filesDir}`);
    } catch (err) {
      hilog.error(0x0000, 'MarkTextScreen', `startScreenCaptureWatcher failed: ${JSON.stringify(err)}`);
    }
  }

  private handleOAuthCallbackWant(want: Want): boolean {
    const uri = want?.uri;
    if (!uri) {
      return false;
    }
    const isAuthCallback =
      uri.startsWith('marktextpro-github-auth:') ||
      uri.startsWith('x-github-client:') ||
      uri.startsWith('x-github-desktop-auth:');
    if (!isAuthCallback) {
      return false;
    }
    try {
      const filesDir = this.context.getApplicationContext()?.filesDir || this.context.filesDir;
      const targetPath = `${filesDir}/pending-oauth-url.txt`;
      const file = fs.openSync(targetPath, fs.OpenMode.CREATE | fs.OpenMode.WRITE_ONLY | fs.OpenMode.TRUNC);
      try {
        fs.writeSync(file.fd, uri);
      } finally {
        fs.closeSync(file);
      }
    } catch (_) {
      // Ignore write failures; user can still paste callback URL or PAT in app
    }
    return true;
  }

  onConfigurationUpdate(config: Configuration) {
    super.onConfigurationUpdate(config);
  }

  onCreate(want: Want, launchParam: AbilityConstant.LaunchParam) {
    if (this.handleOAuthCallbackWant(want)) {
      want.uri = '';
    }
    super.onCreate(want, launchParam);
  }

  onNewWant(want: Want, launchParam: AbilityConstant.LaunchParam): void {
    if (this.handleOAuthCallbackWant(want)) {
      want.uri = '';
    }
    super.onNewWant(want, launchParam);
  }

  onDestroy() {
    if (this.screenWatcher) {
      try {
        this.screenWatcher.stop();
      } catch (_) {}
      this.screenWatcher = undefined;
    }
    super.onDestroy();
  }

  onWindowStageCreate(windowStage: window.WindowStage) {
    super.onWindowStageCreate(windowStage);
    this.startScreenCaptureWatcher();
  }

  onWindowStageDestroy() {
    super.onWindowStageDestroy();
  }

  onForeground() {
    super.onForeground();
  }

  onBackground() {
    super.onBackground();
  }
};
