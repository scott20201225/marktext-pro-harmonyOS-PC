import { resolve, dirname } from 'path'
import type { PluginOption } from 'vite'
import { defineConfig } from 'electron-vite'
import vue from '@vitejs/plugin-vue'
import svgLoader from 'vite-svg-loader'
import postcssPresetEnv from 'postcss-preset-env'
import packageJson from './package.json' with { type: 'json' }
import { fileURLToPath } from 'url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)

const ohosShim = (name: string): string => resolve(__dirname, 'src/ohos/shims', name)

const allDepsToBundle = [
  ...Object.keys(packageJson.dependencies || {}),
  ...Object.keys((packageJson as { optionalDependencies?: Record<string, string> }).optionalDependencies || {})
]

export default defineConfig({
  main: {
    build: {
      externalizeDeps: {
        exclude: allDepsToBundle,
        include: []
      },
      rollupOptions: {
        external: ['electron']
      }
    },
    define: {
      MARKTEXTPRO_VERSION: JSON.stringify(packageJson.version),
      MARKTEXTPRO_VERSION_STRING: JSON.stringify(`v${packageJson.version}`),
      __APP_NAME__: JSON.stringify(packageJson.productName ?? packageJson.name),
      __APP_VERSION__: JSON.stringify(packageJson.version),
      __DARWIN__: 'false',
      __DEV__: 'false',
      __DEV_SECRETS__: 'false',
      __ERROR_REPORTING_ENDPOINT__: 'undefined',
      __LINUX__: 'false',
      __NON_FATAL_ERROR_REPORTING_ENDPOINT__: 'undefined',
      __OAUTH_CLIENT_ID__: JSON.stringify(''),
      __OAUTH_SECRET__: JSON.stringify(''),
      __PROCESS_KIND__: JSON.stringify('main'),
      __RELEASE_CHANNEL__: JSON.stringify('production'),
      __SHA__: JSON.stringify('marktextpro'),
      __UPDATES_URL__: 'null',
      __WIN32__: 'false'
    },
    resolve: {
      alias: {
        '@': resolve(__dirname, 'src/renderer/src'),
        common: resolve(__dirname, 'src/common'),
        muya: resolve(__dirname, '../muyajs'),
        '@shared': resolve(__dirname, 'src/shared'),
        kdbxweb: resolve(__dirname, 'src/kdbxWebApp/kdbxweb/lib/index.ts'),
        keytar: ohosShim('keytar.ts'),
        'native-keymap': ohosShim('native-keymap.ts'),
        ced: ohosShim('ced.ts'),
        'fs-admin': ohosShim('fs-admin.ts'),
        'registry-js': ohosShim('registry-js.ts'),
        '@vscode/ripgrep': ohosShim('ripgrep.ts'),
        dugite: ohosShim('dugite.ts'),
        'electron-updater': ohosShim('electron-updater.ts'),
        'font-list': ohosShim('font-list.ts'),
        fsevents: ohosShim('empty.ts'),
        'cpu-features': ohosShim('empty.ts'),
        'app-path': ohosShim('empty.ts')
      },
      extensions: ['.mjs', '.ts', '.js', '.json']
    }
  },
  preload: {
    build: {
      externalizeDeps: {
        exclude: [...allDepsToBundle, 'pathe'],
        include: []
      },
      rollupOptions: {
        external: ['electron']
      }
    },
    resolve: {
      alias: {
        '@': resolve(__dirname, 'src/renderer/src'),
        common: resolve(__dirname, 'src/common'),
        muya: resolve(__dirname, '../muyajs'),
        '@shared': resolve(__dirname, 'src/shared')
      },
      extensions: ['.mjs', '.ts', '.js', '.json']
    }
  },
  renderer: {
    assetsInclude: ['**/*.md'],
    define: {
      global: 'globalThis'
    },
    resolve: {
      alias: {
        '@': resolve(__dirname, 'src/renderer/src'),
        common: resolve(__dirname, 'src/common'),
        muya: resolve(__dirname, '../muyajs'),
        '@shared': resolve(__dirname, 'src/shared'),
        path: 'pathe'
      },
      extensions: ['.mjs', '.ts', '.js', '.json', '.vue']
    },
    optimizeDeps: {
      include: ['pako', 'pathe'],
      esbuildOptions: {
        define: {
          global: 'globalThis'
        }
      }
    },
    plugins: [vue(), svgLoader()] as PluginOption[],
    css: {
      postcss: {
        plugins: [
          postcssPresetEnv({
            stage: 0,
            features: {
              'nesting-rules': true,
              'logical-properties-and-values': false
            }
          })
        ]
      }
    }
  }
})
