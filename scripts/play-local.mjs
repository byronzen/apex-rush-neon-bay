import { spawn } from 'node:child_process'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import { extname, isAbsolute, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { once } from 'node:events'

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
  '.glb': 'model/gltf-binary',
  '.ktx2': 'image/ktx2',
  '.webp': 'image/webp',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.png': 'image/png',
}

export function createLocalServer(directory, base = '/') {
  const root = resolve(directory)
  if (!base.startsWith('/') || !base.endsWith('/')) throw new Error('子路径前后均须使用斜杠')

  return createServer(async (request, response) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.writeHead(405, { Allow: 'GET, HEAD' }).end()
      return
    }
    let pathname
    try {
      pathname = decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname)
    } catch {
      response.writeHead(400).end()
      return
    }
    if (!pathname.startsWith(base)) {
      response.writeHead(404).end()
      return
    }
    const file = resolve(root, pathname.slice(base.length) || 'index.html')
    const inside = relative(root, file)
    if (!inside || inside === '..' || inside.startsWith('..' + sep) || isAbsolute(inside)) {
      response.writeHead(404).end()
      return
    }
    let info
    try {
      info = await stat(file)
    } catch {
      response.writeHead(404).end()
      return
    }
    if (!info.isFile()) {
      response.writeHead(404).end()
      return
    }
    response.writeHead(200, {
      'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream',
      'Content-Length': info.size,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    })
    if (request.method === 'HEAD') response.end()
    else {
      const stream = createReadStream(file)
      stream.on('error', (error) => response.destroy(error))
      response.on('close', () => stream.destroy())
      stream.pipe(response)
    }
  })
}

async function selfTest(root) {
  const base = '/neon-bay/'
  const server = createLocalServer(root, base).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address()
  const origin = 'http://127.0.0.1:' + port
  const path = origin + base
  try {
    const page = await fetch(path)
    if (!page.ok) throw new Error('找不到 dist/index.html。请先运行 npm run build。')
    const html = await page.text()
    const entry = html.match(/<script[^>]+src="(\.\/[^"]+\.js)"/)?.[1]
    if (!entry) throw new Error('生产构建缺少相对路径脚本入口')

    const files = [
      [entry, 'text/javascript'],
      ['decoders/draco/draco_decoder.wasm', 'application/wasm'],
      ['decoders/basis/basis_transcoder.wasm', 'application/wasm'],
      ['assets/models/car_linyu.glb', 'model/gltf-binary'],
      ['assets/audio/sounds.json', 'application/json'],
    ]
    await Promise.all(files.map(async ([name, type]) => {
      const asset = await fetch(new URL(name, path), { method: 'HEAD' })
      if (!asset.ok || !asset.headers.get('content-type')?.startsWith(type)) {
        throw new Error('子路径资产或 MIME 检查失败 · ' + name)
      }
    }))
    if ((await fetch(origin + '/assets/models/car_linyu.glb')).status !== 404) {
      throw new Error('子路径之外的请求应返回 404')
    }
    if ((await fetch(path + '..%5Cpackage.json')).status !== 404) {
      throw new Error('目录边界检查失败')
    }
    console.log('PASS /neon-bay/ HTML, relative entry, GLB, Draco, Basis, audio, directory boundary')
  } finally {
    await new Promise((done) => server.close(done))
  }
}

function openBrowser(url) {
  if (process.platform === 'win32') {
    const child = spawn('cmd.exe', ['/c', 'start', '', url], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    })
    child.unref()
  }
}

async function listenWithFallback(root, startPort, maxAttempts) {
  for (let offset = 0; offset <= maxAttempts; offset++) {
    const port = startPort + offset
    const server = createLocalServer(root)
    try {
      await new Promise((resolveListen, rejectListen) => {
        server.once('error', rejectListen)
        server.once('listening', resolveListen)
        server.listen(port, '127.0.0.1')
      })
      return server
    } catch (error) {
      server.close()
      if (error?.code === 'EADDRINUSE' && offset < maxAttempts) continue
      throw error
    }
  }
  throw new Error('找不到可用本地端口，请通过 --port 指定端口')
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('../dist/', import.meta.url))
  try {
    if (process.argv.includes('--self-test')) {
      await selfTest(root)
    } else {
      const noOpen = process.argv.includes('--no-open')
      const portIndex = process.argv.indexOf('--port')
      const explicitPort = portIndex !== -1
      const port = explicitPort ? Number(process.argv[portIndex + 1]) : 4178
      if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('端口须为 0–65535')
      await stat(resolve(root, 'index.html'))
      const server = await listenWithFallback(root, port, explicitPort ? 0 : 25)
      const url = 'http://127.0.0.1:' + server.address().port + '/'
      console.log('')
      console.log('======================================================')
      console.log('  《极速破界：霓虹湾 / Apex Rush: Neon Bay》v3.1.0 稳定版 本地试玩服务已启动！')
      console.log('  试玩地址：' + url)
      console.log('======================================================')
      console.log('  1. 系统将自动打开你的默认外部浏览器进入游戏；')
      console.log('  2. 若浏览器未自动弹出，可手动复制上方网址到 Chrome/Edge；')
      console.log('  3. 游玩期间请保持本窗口开启，结束试玩时直接关闭本窗口即可。')
      console.log('')
      if (!noOpen) openBrowser(url)
    }
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
