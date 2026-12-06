'use strict'

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const hub = require('../lib/hub')

const SERVER_INFO = {
  name: '@layergrab/mcp',
  version: '0.1.0',
}

const DEFAULT_PROTOCOL_VERSION = '2024-11-05'

function defaultConfigPath() {
  return process.env.LAYERGRAB_CONFIG_PATH || path.join(os.homedir(), '.config', 'layergrab', 'mcp-credentials.json')
}

function readSavedKey(configPath = defaultConfigPath()) {
  if (process.env.LAYERGRAB_API_KEY && process.env.LAYERGRAB_API_KEY.trim()) {
    return process.env.LAYERGRAB_API_KEY.trim()
  }
  try {
    const raw = JSON.parse(fs.readFileSync(configPath, 'utf8'))
    return typeof raw.apiKey === 'string' && raw.apiKey.trim() ? raw.apiKey.trim() : null
  } catch {
    return null
  }
}

function writeSavedKey(apiKey, configPath = defaultConfigPath()) {
  const dir = path.dirname(configPath)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  fs.writeFileSync(configPath, JSON.stringify({ apiKey, savedAt: new Date().toISOString() }, null, 2) + '\n', { mode: 0o600 })
}

function slugify(name) {
  return (
    String(name || 'layer')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'layer'
  )
}

async function downloadFile(url, destPath) {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`Failed to download output layer (HTTP ${res.status}).`)
  const buf = Buffer.from(await res.arrayBuffer())
  fs.writeFileSync(destPath, buf)
}

async function saveSplitOutputs(result, outputDir) {
  fs.mkdirSync(outputDir, { recursive: true })
  const saved = {
    jobId: result.jobId,
    chargedCredits: result.charged,
    locked: Boolean(result.locked),
    canvas: { width: result.base.width, height: result.base.height },
    outputDir,
    backgroundFile: null,
    layers: [],
  }

  if (result.locked) {
    saved.unlockCost = result.unlockCost
    saved.unlockExpiresAt = result.unlockExpiresAt || null
    saved.layers = result.layers.map((l, i) => ({
      index: i + 1,
      name: l.name,
      zIndex: l.zIndex,
      box: l.box,
      file: null,
    }))
    const manifestPath = path.join(outputDir, 'manifest.json')
    fs.writeFileSync(manifestPath, JSON.stringify(saved, null, 2) + '\n')
    saved.manifestFile = manifestPath
    return saved
  }

  const bgPath = path.join(outputDir, '00-background-filled.png')
  await downloadFile(result.base.url, bgPath)
  saved.backgroundFile = bgPath

  for (let i = 0; i < result.layers.length; i++) {
    const l = result.layers[i]
    const filename = `${String(i + 1).padStart(2, '0')}-${slugify(l.name)}.png`
    const filePath = path.join(outputDir, filename)
    await downloadFile(l.url, filePath)
    saved.layers.push({
      index: i + 1,
      name: l.name,
      description: l.description,
      zIndex: l.zIndex,
      box: l.box,
      file: filePath,
    })
  }

  const manifestPath = path.join(outputDir, 'manifest.json')
  fs.writeFileSync(manifestPath, JSON.stringify(saved, null, 2) + '\n')
  saved.manifestFile = manifestPath
  return saved
}

const TOOLS = [
  {
    name: 'layergrab_login',
    description:
      'Connect a LayerGrab account via browser device authorization (same Google account & credits as layergrab.com). Call with action="start" to get the approval URL, then action="poll" after approving in your browser.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['start', 'poll'],
          description: 'Use "start" to generate a one-time approval URL, then "poll" once the user clicks Approve in the browser.',
        },
        device_code: {
          type: 'string',
          description: 'Required when action="poll": the device_code returned by action="start".',
        },
      },
      required: ['action'],
    },
  },
  {
    name: 'layergrab_account',
    description: 'Check the connected LayerGrab account email, remaining credit balance, per-layer credit rate, and estimated remaining layers.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'layergrab_extract_one_layer',
    description:
      'Extract one named visual element (e.g. "the red 20% OFF badge", "the headline text", "the main character") onto its own transparent PNG layer and reconstruct the filled background behind it (One layer mode; first One layer split per account is free).',
    inputSchema: {
      type: 'object',
      properties: {
        image_path: {
          type: 'string',
          description: 'Absolute path to a local PNG or JPEG source image (up to 20 MB, min 200 px edge).',
        },
        element: {
          type: 'string',
          description: 'Single element in English to separate onto its own layer (default: "The main subject"). Do not ask for all layers here.',
        },
        output_dir: {
          type: 'string',
          description: 'Optional directory where 00-background-filled.png, 01-<element>.png and manifest.json will be written.',
        },
      },
      required: ['image_path'],
    },
  },
  {
    name: 'layergrab_split_all_layers',
    description:
      'Split a flat PNG or JPEG image into up to 16 English-named transparent PNG layers plus an inpainted filled background (All layers mode), saving all PNG layers and a bounding-box manifest.json to disk.',
    inputSchema: {
      type: 'object',
      properties: {
        image_path: {
          type: 'string',
          description: 'Absolute path to a local PNG or JPEG source image (up to 20 MB, min 200 px edge).',
        },
        focus: {
          type: 'string',
          description: 'Optional English prompt listing specific elements to separate (leave empty to split every distinct element automatically).',
        },
        output_dir: {
          type: 'string',
          description: 'Optional directory where numbered PNG layers, 00-background-filled.png and manifest.json will be written.',
        },
      },
      required: ['image_path'],
    },
  },
]

function loadLocalImage(imagePath) {
  if (!imagePath || typeof imagePath !== 'string') {
    throw new Error('image_path is required.')
  }
  const resolved = path.resolve(imagePath)
  if (!fs.existsSync(resolved)) {
    throw new Error(`Image file not found: ${resolved}`)
  }
  const stat = fs.statSync(resolved)
  if (!stat.isFile()) {
    throw new Error(`Path is not a regular file: ${resolved}`)
  }
  if (stat.size > 20 * 1024 * 1024) {
    throw new Error('That image is over 20 MB. Use a PNG or JPEG under 20 MB.')
  }
  const buf = fs.readFileSync(resolved)
  const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
  const mime = hub.uploadTypeOf(bytes)
  if (!mime) {
    throw new Error('Unsupported file format: convert the image to PNG or JPEG before splitting.')
  }
  return { resolved, bytes, mime, filename: path.basename(resolved) }
}

function defaultOutputDirFor(imagePath, suffix) {
  const dir = path.dirname(imagePath)
  const stem = path.basename(imagePath, path.extname(imagePath))
  return path.join(dir, `${stem}-${suffix}`)
}

function textResult(obj, isError = false) {
  const text = typeof obj === 'string' ? hub.redact(obj) : hub.redact(JSON.stringify(obj, null, 2))
  return {
    content: [{ type: 'text', text }],
    ...(isError ? { isError: true } : {}),
  }
}

function createMcpHandler(deps = {}) {
  const api = { ...hub, ...deps }
  const configPath = deps.configPath || defaultConfigPath()
  const pendingGrants = new Map()

  async function callTool(name, args = {}) {
    try {
      if (name === 'layergrab_login') {
        if (args.action === 'start') {
          const grant = await api.startConnect('LayerGrab MCP')
          pendingGrants.set(grant.deviceCode, grant)
          return textResult({
            status: 'pending_approval',
            approval_url: grant.url,
            user_code: grant.userCode,
            device_code: grant.deviceCode,
            instructions: `Open ${grant.url} in your browser, sign in with Google, click Approve, then call layergrab_login with action="poll" and device_code="${grant.deviceCode}".`,
          })
        }
        if (args.action === 'poll') {
          if (!args.device_code) throw new Error('device_code is required when action="poll".')
          const grant = pendingGrants.get(args.device_code) || {
            deviceCode: args.device_code,
            expiresAt: Date.now() + 120_000,
            interval: 3000,
          }
          const key = await api.waitForApproval(grant)
          writeSavedKey(key, configPath)
          pendingGrants.delete(args.device_code)
          const account = await api.getAccount(key)
          return textResult({
            status: 'connected',
            email: account.email,
            credits: account.credits,
            approx_layers: api.layersFor(account),
          })
        }
        throw new Error('action must be "start" or "poll".')
      }

      const key = readSavedKey(configPath)
      if (!key) {
        return textResult(
          'Not signed in to LayerGrab. Set LAYERGRAB_API_KEY or call the layergrab_login tool with action="start" to connect your account in one browser click.',
          true,
        )
      }

      if (name === 'layergrab_account') {
        const account = await api.getAccount(key)
        return textResult({
          email: account.email,
          name: account.name,
          credits: account.credits,
          credits_per_layer: account.creditsPerLayer,
          approx_layers_remaining: api.layersFor(account),
          pricing_url: api.pricingUrl('mcp'),
        })
      }

      if (name === 'layergrab_extract_one_layer') {
        const element = String(args.element || api.ONE_LAYER_DEFAULT).trim() || api.ONE_LAYER_DEFAULT
        if (api.isAllLayersRequest(element)) {
          return textResult(
            'layergrab_extract_one_layer extracts a single named element (for example, "the red badge" or "the headline text"). Name one specific element, or use layergrab_split_all_layers instead.',
            true,
          )
        }
        const img = loadLocalImage(args.image_path)
        const outDir = args.output_dir ? path.resolve(args.output_dir) : defaultOutputDirFor(img.resolved, 'one-layer')
        const result = await api.split({
          key,
          bytes: img.bytes,
          mime: img.mime,
          filename: img.filename,
          hint: api.oneLayerHint(element),
        })
        const saved = await (deps.saveSplitOutputs || saveSplitOutputs)(result, outDir)
        return textResult(saved)
      }

      if (name === 'layergrab_split_all_layers') {
        const img = loadLocalImage(args.image_path)
        const outDir = args.output_dir ? path.resolve(args.output_dir) : defaultOutputDirFor(img.resolved, 'layers')
        const result = await api.split({
          key,
          bytes: img.bytes,
          mime: img.mime,
          filename: img.filename,
          hint: args.focus ? String(args.focus).trim() : '',
        })
        const saved = await (deps.saveSplitOutputs || saveSplitOutputs)(result, outDir)
        return textResult(saved)
      }

      return textResult(`Unknown tool: ${name}`, true)
    } catch (err) {
      return textResult((err && err.message) || String(err), true)
    }
  }

  async function handleMessage(msg) {
    if (!msg || typeof msg !== 'object') return null
    const { id, method, params } = msg
    // JSON-RPC notifications have no id and expect no response
    if (id === undefined) return null

    try {
      if (method === 'initialize') {
        const requested = params && typeof params.protocolVersion === 'string' ? params.protocolVersion : DEFAULT_PROTOCOL_VERSION
        return {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: requested,
            capabilities: { tools: {} },
            serverInfo: SERVER_INFO,
          },
        }
      }
      if (method === 'ping') {
        return { jsonrpc: '2.0', id, result: {} }
      }
      if (method === 'tools/list') {
        return { jsonrpc: '2.0', id, result: { tools: TOOLS } }
      }
      if (method === 'tools/call') {
        const toolName = params && params.name
        const toolArgs = (params && params.arguments) || {}
        const result = await callTool(toolName, toolArgs)
        return { jsonrpc: '2.0', id, result }
      }
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Method not found: ${method}` },
      }
    } catch (err) {
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32603, message: hub.redact((err && err.message) || String(err)) },
      }
    }
  }

  return { handleMessage, callTool }
}

function startStdioServer(deps) {
  const { handleMessage } = createMcpHandler(deps)
  let buffer = Buffer.alloc(0)
  let useContentLength = false

  function send(payload) {
    if (!payload) return
    const json = JSON.stringify(payload)
    if (useContentLength) {
      const len = Buffer.byteLength(json, 'utf8')
      process.stdout.write(`Content-Length: ${len}\r\n\r\n${json}`)
    } else {
      process.stdout.write(`${json}\n`)
    }
  }

  async function drain() {
    while (buffer.length > 0) {
      const head = buffer.subarray(0, 64).toString('utf8')
      if (/^Content-Length:/i.test(head)) {
        useContentLength = true
        const sep = buffer.indexOf('\r\n\r\n')
        if (sep < 0) return
        const headerStr = buffer.subarray(0, sep).toString('utf8')
        const m = headerStr.match(/Content-Length:\s*(\d+)/i)
        if (!m) {
          buffer = buffer.subarray(sep + 4)
          continue
        }
        const len = Number(m[1])
        const total = sep + 4 + len
        if (buffer.length < total) return
        const body = buffer.subarray(sep + 4, total).toString('utf8')
        buffer = buffer.subarray(total)
        let parsed
        try {
          parsed = JSON.parse(body)
        } catch {
          continue
        }
        const reply = await handleMessage(parsed)
        send(reply)
      } else {
        const nl = buffer.indexOf('\n')
        if (nl < 0) return
        const line = buffer.subarray(0, nl).toString('utf8').trim()
        buffer = buffer.subarray(nl + 1)
        if (!line) continue
        let parsed
        try {
          parsed = JSON.parse(line)
        } catch {
          continue
        }
        const reply = await handleMessage(parsed)
        send(reply)
      }
    }
  }

  process.stdin.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk])
    drain().catch(() => {})
  })
}

module.exports = {
  SERVER_INFO,
  TOOLS,
  createMcpHandler,
  startStdioServer,
  readSavedKey,
  writeSavedKey,
}
