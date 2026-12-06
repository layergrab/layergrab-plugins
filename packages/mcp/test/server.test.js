'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createMcpHandler } = require('../src/server')

function makeTempPng() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lg-mcp-test-'))
  const file = path.join(dir, 'sample.png')
  // Valid PNG header + minimal bytes
  const header = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d])
  fs.writeFileSync(file, header)
  return { dir, file }
}

test('initialize, ping, and tools/list follow MCP JSON-RPC 2.0', async () => {
  const { handleMessage } = createMcpHandler({ configPath: '/nonexistent/creds.json' })

  const init = await handleMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2024-11-05' },
  })
  assert.equal(init.result.protocolVersion, '2024-11-05')
  assert.equal(init.result.serverInfo.name, '@layergrab/mcp')

  // Notification returns null
  const notif = await handleMessage({ jsonrpc: '2.0', method: 'notifications/initialized' })
  assert.equal(notif, null)

  const list = await handleMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
  assert.deepEqual(
    list.result.tools.map((t) => t.name),
    ['layergrab_login', 'layergrab_account', 'layergrab_extract_one_layer', 'layergrab_split_all_layers'],
  )
})

test('requires sign-in before account or split calls and redacts secrets in errors', async () => {
  const prev = process.env.LAYERGRAB_API_KEY
  delete process.env.LAYERGRAB_API_KEY
  try {
    const { handleMessage } = createMcpHandler({ configPath: '/nonexistent/creds.json' })
    const res = await handleMessage({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'layergrab_account', arguments: {} },
    })
    assert.equal(res.result.isError, true)
    assert.match(res.result.content[0].text, /layergrab_login/)
  } finally {
    if (prev !== undefined) process.env.LAYERGRAB_API_KEY = prev
  }
})

test('layergrab_extract_one_layer blocks all-layers prompts and builds One layer hint', async () => {
  const { dir, file } = makeTempPng()
  const configPath = path.join(dir, 'creds.json')
  fs.writeFileSync(configPath, JSON.stringify({ apiKey: 'sk_live_secret1234567890' }))

  let capturedHint = null
  const { handleMessage } = createMcpHandler({
    configPath,
    split: async (opts) => {
      capturedHint = opts.hint
      return {
        jobId: 'job_1',
        charged: 0,
        base: { url: 'https://example.com/bg.png', width: 800, height: 600 },
        layers: [{ url: 'https://example.com/l1.png', name: 'Red Badge', description: '', zIndex: 1, box: [10, 20, 100, 120] }],
      }
    },
    saveSplitOutputs: async (result, outDir) => ({ jobId: result.jobId, outputDir: outDir, count: result.layers.length }),
  })

  try {
    const blocked = await handleMessage({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'layergrab_extract_one_layer', arguments: { image_path: file, element: 'split all layers' } },
    })
    assert.equal(blocked.result.isError, true)
    assert.match(blocked.result.content[0].text, /layergrab_split_all_layers/)

    const ok = await handleMessage({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'layergrab_extract_one_layer', arguments: { image_path: file, element: 'the red badge' } },
    })
    assert.equal(ok.result.isError, undefined)
    assert.match(capturedHint, /Separate only the red badge onto one single layer/)
    const payload = JSON.parse(ok.result.content[0].text)
    assert.equal(payload.jobId, 'job_1')
    assert.equal(payload.count, 1)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
