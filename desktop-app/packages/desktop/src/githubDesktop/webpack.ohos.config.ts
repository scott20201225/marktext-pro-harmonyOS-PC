import * as path from 'path'
import * as webpack from 'webpack'
import * as fs from 'fs-extra'
import HtmlWebpackPlugin from 'html-webpack-plugin'
import MiniCssExtractPlugin from 'mini-css-extract-plugin'
import { fileURLToPath } from 'url'
import { createRequire } from 'module'
import { getReplacements } from './upstream/app-info'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const require = createRequire(import.meta.url)

const upstreamDir = path.resolve(__dirname, 'upstream')
const shimsDir = path.resolve(__dirname, 'ohos-shims')
const outDir = path.resolve(__dirname, 'out-ohos')

const copyGitHubDesktopStaticPlugin: webpack.WebpackPluginInstance = {
  apply(compiler) {
    compiler.hooks.afterEmit.tap('CopyGitHubDesktopOhosStaticPlugin', () => {
      fs.copySync(
        path.resolve(upstreamDir, 'static', 'common'),
        path.resolve(outDir, 'static'),
        { overwrite: true }
      )
    })
  },
}

const bufferPath = require.resolve('buffer/')
const eventsPath = require.resolve('events/')
const pathShimPath = path.join(shimsDir, 'path.ts')
const pathBrowserifyPath = require.resolve('path-browserify')
const reactJsxRuntimePath = require.resolve('react/jsx-runtime')

const aliases: Record<string, string | false> = {
  electron: path.join(shimsDir, 'electron.ts'),
  'electron/renderer': path.join(shimsDir, 'electron.ts'),
  'electron/common': path.join(shimsDir, 'electron.ts'),
  dugite: path.join(shimsDir, 'dugite.ts'),
  keytar: path.join(shimsDir, 'keytar.ts'),
  'fs/promises': path.join(shimsDir, 'fsPromises.ts'),
  'node:fs/promises': path.join(shimsDir, 'fsPromises.ts'),
  fs: path.join(shimsDir, 'fs.ts'),
  'node:fs': path.join(shimsDir, 'fs.ts'),
  os: path.join(shimsDir, 'os.ts'),
  'node:os': path.join(shimsDir, 'os.ts'),
  crypto: path.join(shimsDir, 'crypto.ts'),
  'node:crypto': path.join(shimsDir, 'crypto.ts'),
  path: pathShimPath,
  'node:path': pathShimPath,
  'path-browserify-real': pathBrowserifyPath,
  url: path.join(shimsDir, 'url.ts'),
  'node:url': path.join(shimsDir, 'url.ts'),
  child_process: path.join(shimsDir, 'childProcess.ts'),
  'node:child_process': path.join(shimsDir, 'childProcess.ts'),
  stream: path.join(shimsDir, 'stream.ts'),
  'node:stream': path.join(shimsDir, 'stream.ts'),
  net: path.join(shimsDir, 'net.ts'),
  'node:net': path.join(shimsDir, 'net.ts'),
  util: path.join(shimsDir, 'util.ts'),
  'node:util': path.join(shimsDir, 'util.ts'),
  assert: path.join(shimsDir, 'assert.ts'),
  'node:assert': path.join(shimsDir, 'assert.ts'),
  querystring: path.join(shimsDir, 'querystring.ts'),
  'node:querystring': path.join(shimsDir, 'querystring.ts'),
  timers: path.join(shimsDir, 'timers.ts'),
  'node:timers': path.join(shimsDir, 'timers.ts'),
  process: path.join(shimsDir, 'process.js'),
  'node:process': path.join(shimsDir, 'process.js'),
  buffer: bufferPath,
  'node:buffer': bufferPath,
  events: eventsPath,
  'node:events': eventsPath,
  'source-map-support': path.join(shimsDir, 'sourceMapSupport.ts'),
  'fs-admin': path.join(shimsDir, 'fsAdmin.ts'),
  'registry-js': path.join(shimsDir, 'registryJs.ts'),
  koffi: path.join(shimsDir, 'fsAdmin.ts'),
  '@github/copilot-sdk/dist/generated/rpc': path.join(shimsDir, 'copilotSdk.ts'),
  '@github/copilot-sdk': path.join(shimsDir, 'copilotSdk.ts'),
  'desktop-notifications/dist/notification-callback': path.resolve(upstreamDir, 'shims/desktop-notifications.ts'),
  'desktop-notifications': path.resolve(upstreamDir, 'shims/desktop-notifications.ts'),
  'desktop-trampoline': path.resolve(upstreamDir, 'vendor/desktop-trampoline/index.ts'),
  'windows-argv-parser': path.resolve(upstreamDir, 'vendor/windows-argv-parser/index.ts'),
  'process-proxy': path.resolve(upstreamDir, 'shims/process-proxy.ts'),
  'react/jsx-runtime': reactJsxRuntimePath,
  '7zip': false,
}

const rendererOhosConfig: webpack.Configuration = {
  mode: 'production',
  devtool: false,
  target: 'web',
  entry: { renderer: path.resolve(upstreamDir, 'src/ui/index') },
  output: {
    filename: '[name].js',
    path: outDir,
    clean: true,
    publicPath: './',
  },
  module: {
    rules: [
      {
        test: /\.tsx?$/,
        include: [
          path.resolve(upstreamDir, 'src'),
          path.resolve(upstreamDir, 'vendor'),
          path.resolve(upstreamDir, 'shims'),
          shimsDir,
        ],
        use: [
          {
            loader: 'ts-loader',
            options: {
              configFile: path.resolve(upstreamDir, 'tsconfig.renderer.json'),
              transpileOnly: true,
            },
          },
        ],
        exclude: /node_modules/,
      },
      {
        test: /\.(jpe?g|png|gif|ico)$/,
        type: 'asset/resource',
        generator: {
          filename: '[path][name][ext]',
        },
      },
      {
        test: /\.cmd$/,
        type: 'asset/resource',
      },
      {
        test: /\.(scss|css)$/,
        use: [MiniCssExtractPlugin.loader, 'css-loader', 'sass-loader'],
      },
    ],
  },
  resolve: {
    extensions: ['.js', '.ts', '.tsx'],
    aliasFields: ['browser'],
    alias: aliases,
    fallback: {
      zlib: false,
      http: false,
      https: false,
      tls: false,
      dns: false,
    },
  },
  plugins: [
    new webpack.NormalModuleReplacementPlugin(/^node:/, resource => {
      resource.request = resource.request.replace(/^node:/, '')
    }),
    new HtmlWebpackPlugin({
      template: path.join(upstreamDir, 'static', 'index.html'),
      chunks: ['renderer'],
    }),
    new webpack.ProvidePlugin({
      Buffer: ['buffer', 'Buffer'],
      process: path.join(shimsDir, 'process.js'),
      setImmediate: [path.join(shimsDir, 'timers.ts'), 'setImmediate'],
      clearImmediate: [path.join(shimsDir, 'timers.ts'), 'clearImmediate'],
    }),
    new webpack.NormalModuleReplacementPlugin(/^vscode-jsonrpc$/, resource => {
      resource.request = 'vscode-jsonrpc/lib/node/main.js'
    }),
    new webpack.NormalModuleReplacementPlugin(
      /vscode-jsonrpc[\\/]node(\.js)?$/,
      resource => {
        resource.request = 'vscode-jsonrpc/lib/node/main.js'
      }
    ),
    new webpack.DefinePlugin(
      Object.assign({}, getReplacements(), {
        __PROCESS_KIND__: JSON.stringify('ui'),
        __DARWIN__: JSON.stringify(false),
        __WIN32__: JSON.stringify(false),
        __LINUX__: JSON.stringify(true),
        __DEV__: JSON.stringify(false),
        'process.platform': JSON.stringify('linux'),
        __dirname: 'globalThis.__OHOS_APP_DIRNAME__',
      })
    ),
    new MiniCssExtractPlugin({ filename: 'renderer.css' }),
    copyGitHubDesktopStaticPlugin,
  ],
}

export default rendererOhosConfig
