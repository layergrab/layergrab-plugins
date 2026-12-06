// The LayerGrab panel in Sketch (owner 2026-11-13: "the same as the Photoshop panel"). One floating web view panel that
// stays up: avatar and balance on top, One layer / All layers, the box, Split, then the progress, result or error
// inline, and Buy credits / Sign out at the bottom. The page is the Figma plugin's panel (plugins/figma/ui.html, copied
// by scripts/sync-sketch-ui.mjs), so the message protocol below is the same one plugins/figma/src/code.js speaks.

import sketch from 'sketch'
import Settings from 'sketch/settings'
import BrowserWindow from 'sketch-module-web-view'
import { getWebview } from 'sketch-module-web-view/remote'
import { CLIENT_NAME, DISCONNECTED, SOURCE, clearKey, hubClient, readKey, saveKey } from './account'

const { Group, Image, Rectangle } = sketch

const PANEL_ID = 'com.layergrab.sketch.webview'
const MODE_KEY = 'layergrab-mode'
// The model refuses images under 512 × 512 worth of pixels and works best up to about 2K on the long side.
const MAX_UPLOAD_EDGE = 2048
const UNLOCKED_NOTE = 'Your layers are unlocked. Open them under Usage on layergrab.com/account/usage.'

function openUrl(url) {
  NSWorkspace.sharedWorkspace().openURL(NSURL.URLWithString(url))
}

/** Export scale for a layer: big enough for the model, never above MAX_UPLOAD_EDGE. */
function exportScale(frame) {
  const { uploadScale } = require('../../../packages/core/layout.js')
  return Math.max(0.1, uploadScale(frame.width, frame.height, { maxEdge: MAX_UPLOAD_EDGE, maxUp: 2 }))
}

/**
 * Where the result goes. An artboard gets the group inside it at (0,0); any
 * other layer gets it as a sibling directly above, at the same position.
 */
function placementFor(layer) {
  if (layer.type === 'Artboard') return { parent: layer, x: 0, y: 0, index: layer.layers.length }
  return { parent: layer.parent, x: layer.frame.x, y: layer.frame.y, index: layer.index + 1 }
}

async function download(url) {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`Could not download a layer (HTTP ${res.status}).`)
  return res.blob() // NSData — Sketch's Image takes it as-is
}

export default function onRun() {
  const open = getWebview(PANEL_ID)
  if (open) {
    open.show()
    open.focus()
    return
  }

  const hub = hubClient()
  const win = new BrowserWindow({
    identifier: PANEL_ID,
    title: 'LayerGrab',
    width: 320,
    height: 500,
    show: false,
    alwaysOnTop: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
  })
  const post = (msg) => win.webContents.executeJavaScript(`window.lgReceive(${JSON.stringify(msg)})`).catch(() => {})
  const status = (text, sub, pct) => post({ type: 'status', text, sub: sub || '', pct })
  const safe = (e) => hub.redact((e && e.message) || String(e))

  let account = null
  let connectSignal = null
  let purchaseSignal = null
  let splitSignal = null
  /** A split the balance could not pay for (docs/08): nothing delivered or charged yet. */
  let locked = null

  async function signedOut(note) {
    clearKey()
    account = null
    post({ type: 'signed-out', note: note || '' })
  }

  /** Show the connected account, or the Connect screen if the key no longer works. */
  async function showAccount(note) {
    const key = readKey()
    if (!key) return post({ type: 'signed-out' })
    try {
      account = await hub.getAccount(key)
      post({ type: 'ready', account, layers: hub.layersFor(account), note })
    } catch (e) {
      if (hub.isDisconnected(e)) return signedOut(DISCONNECTED)
      // Offline or the service is down: keep the key and let the user retry.
      post({ type: 'ready', account: null, error: safe(e) })
    }
  }

  async function connect() {
    if (connectSignal) connectSignal.aborted = true
    const signal = (connectSignal = { aborted: false })
    try {
      const grant = await hub.startConnect(CLIENT_NAME)
      post({ type: 'connecting', code: grant.userCode, url: grant.url, msLeft: grant.expiresAt - Date.now() })
      openUrl(grant.url)
      const key = await hub.waitForApproval(grant, { signal, onTick: (msLeft) => post({ type: 'connect-tick', msLeft }) })
      saveKey(key)
      await showAccount()
    } catch (e) {
      if (e instanceof hub.CancelledError) return post({ type: 'signed-out' })
      post({ type: 'signed-out', note: safe(e) })
    } finally {
      if (connectSignal === signal) connectSignal = null
    }
  }

  /** Send the user to the website to buy credits, and pick the new balance up as soon as it lands. */
  async function buy() {
    openUrl(hub.pricingUrl(SOURCE))
    const key = readKey()
    if (!key || !account) return
    if (purchaseSignal) purchaseSignal.aborted = true
    const signal = (purchaseSignal = { aborted: false })
    post({ type: 'purchase-waiting' })
    try {
      const next = await hub.waitForPurchase(key, account, { signal })
      if (next) {
        account = next
        post({ type: 'ready', account, layers: hub.layersFor(account), note: 'Your new balance is here. Thanks!' })
      } else post({ type: 'purchase-stopped' })
    } catch (e) {
      if (hub.isDisconnected(e)) signedOut(DISCONNECTED)
    }
  }

  function lockedMessage(result, note) {
    const total = result.layers.length + 1
    const cost = result.unlockCost.toLocaleString('en-US')
    return {
      type: 'locked',
      text: `Your image split into ${total} layers`,
      sub: `${note ? `${note} ` : ''}Your credits did not cover all of them, so none were added or charged. Unlock all ${total} for ${cost} credits.`,
      unlockLabel: `Unlock ${total} layers · ${cost} credits`,
    }
  }

  async function split(hint, signal) {
    const key = readKey()
    if (!key) return post({ type: 'signed-out' })
    const doc = sketch.getSelectedDocument()
    const selected = doc ? doc.selectedLayers.layers : []
    if (selected.length !== 1) {
      return post({ type: 'failed', text: 'Select one image', sub: 'Select one image, group or artboard on the canvas, then split again.' })
    }
    const layer = selected[0]
    const frame = layer.frame
    const check = () => {
      if (signal.aborted) throw new hub.CancelledError()
    }

    status('Reading the image…', `"${layer.name}", ${Math.round(frame.width)} × ${Math.round(frame.height)}`, 3)
    const png = sketch.export(layer, { formats: 'png', output: false, scales: String(exportScale(frame)) })
    check()

    const result = await hub.split({
      key,
      bytes: png,
      mime: 'image/png',
      filename: layer.name,
      hint,
      signal,
      // Sketch's fetch sends a Buffer body as raw bytes.
      putBytes: async (url, headers, bytes) => {
        const res = await fetch(url, { method: 'PUT', headers, body: Buffer.from(bytes) })
        if (!res.ok) throw new Error(`The upload failed (HTTP ${res.status}). Try again.`)
      },
      onStatus: ({ phase, elapsedMs }) => {
        const t = hub.formatElapsed(elapsedMs)
        if (phase === 'uploading') status('Uploading…', 'Sending the image to LayerGrab', 8)
        else if (phase === 'queued') status(`Waiting for the AI model… ${t}`, hub.waitNote(elapsedMs, 'Usually about a minute in total. You can keep working in Sketch.'), 12)
        else status(`Splitting into layers… ${t}`, hub.waitNote(elapsedMs, 'Usually about a minute. You can keep working in Sketch.'), 15 + 55 * Math.min(1, elapsedMs / 90000))
      },
    })
    check()
    if (result.locked) {
      locked = { result, layer, frame, doc }
      return post(lockedMessage(result))
    }
    await place(result, { layer, frame, doc, check })
  }

  async function unlock(signal) {
    const key = readKey()
    if (!key) return post({ type: 'signed-out' })
    if (!locked) return
    const { result, layer, frame, doc } = locked
    status('Unlocking your layers…', 'Just a moment.', 30)
    // One call: the hub charges the price fixed at split time and hands the files over.
    const unlocked = await hub.unlock({ key, result, signal })
    locked = null // paid from here on
    await place(unlocked, {
      layer,
      frame,
      doc,
      check: () => {
        if (signal.aborted) throw new hub.CancelledError()
      },
    })
  }

  /** Download a delivered result and add it as the "LayerGrab" group above the image. */
  async function place(result, { layer, frame, doc, check }) {
    // Boxes are in the base image's pixels; the layer's frame is in points. Downloading the base first gives its pixel
    // size, so every box maps by the same factor regardless of the export scale or the model's output size.
    const total = result.layers.length + 1
    let downloaded = 0
    const tick = () => status(`Downloading layers ${++downloaded} of ${total}…`, 'Almost done', 70 + 25 * (downloaded / total))
    status(`Downloading layers 0 of ${total}…`, 'Almost done', 70)
    const baseData = await download(result.base.url)
    tick()
    const rep = NSImage.alloc().initWithData(baseData).representations().firstObject()
    const sx = frame.width / Number(rep.pixelsWide())
    const sy = frame.height / Number(rep.pixelsHigh())
    const layerData = await Promise.all(result.layers.map((l) => download(l.url).then((d) => (tick(), d))))
    check()

    const children = [new Image({ name: 'Background (filled)', image: baseData, frame: new Rectangle(0, 0, frame.width, frame.height) })]
    result.layers.forEach((l, i) => {
      const [x1, y1, x2, y2] = l.box
      children.push(new Image({ name: l.name, image: layerData[i], frame: new Rectangle(x1 * sx, y1 * sy, (x2 - x1) * sx, (y2 - y1) * sy) }))
    })
    const target = placementFor(layer)
    const group = new Group({
      name: 'LayerGrab',
      parent: target.parent,
      frame: new Rectangle(target.x, target.y, frame.width, frame.height),
      layers: children, // first = bottom, so the background sits under everything
    })
    group.index = target.index
    group.adjustToFit()
    doc.selectedLayers.clear()
    group.selected = true
    // One line, like the Photoshop panel
    post({ type: 'done', text: `Done — ${children.length} layers added${result.charged ? `, ${result.charged} credits used` : ''}.` })
  }

  win.webContents.on('lg', async (msg) => {
    if (!msg || !msg.type) return
    if (msg.type === 'connect') connect()
    else if (msg.type === 'cancel-connect') {
      if (connectSignal) connectSignal.aborted = true
    } else if (msg.type === 'open') openUrl(msg.url)
    else if (msg.type === 'save-mode') Settings.setSettingForKey(MODE_KEY, msg.mode === 'all' ? 'all' : 'one')
    else if (msg.type === 'disconnect') signedOut('Signed out. To also remove this device from your account, visit layergrab.com/account/connect.')
    else if (msg.type === 'buy') buy()
    else if (msg.type === 'cancel') {
      if (splitSignal) splitSignal.aborted = true
      status('Cancelling…')
    } else if (msg.type === 'unlock') {
      if (splitSignal) return
      splitSignal = { aborted: false }
      try {
        await unlock(splitSignal)
      } catch (e) {
        const cancelled = e instanceof hub.CancelledError
        if (hub.isDisconnected(e)) return signedOut(DISCONNECTED)
        if (!locked) post({ type: 'failed', text: cancelled ? 'Cancelled' : 'Unlocking failed', sub: cancelled ? UNLOCKED_NOTE : `${safe(e)} ${UNLOCKED_NOTE}` })
        else if (cancelled) post(lockedMessage(locked.result, 'Cancelled.'))
        else if (hub.isOutOfCredits(e)) {
          const have = e.params && e.params.available != null ? ` You have ${e.params.available.toLocaleString('en-US')}.` : ''
          post({ ...lockedMessage(locked.result), type: 'failed', text: 'Not enough credits', sub: `Unlocking needs ${locked.result.unlockCost.toLocaleString('en-US')} credits.${have} Buy credits, then click Unlock again.`, outOfCredits: true, canUnlock: true })
        } else if (e.code === 'jobs.unlock_expired') {
          locked = null // the hub has dropped the files; there is nothing left to unlock
          post({ type: 'failed', text: 'These layers have expired', sub: safe(e) })
        } else post({ ...lockedMessage(locked.result), type: 'failed', text: 'Unlocking failed', sub: safe(e), canUnlock: true })
      } finally {
        splitSignal = null
        showAccount()
      }
    } else if (msg.type === 'split') {
      if (splitSignal) return
      locked = null
      splitSignal = { aborted: false }
      try {
        if (msg.mode === 'one' && hub.isAllLayersRequest(msg.hint)) {
          post({ type: 'failed', text: 'One layer splits one element', sub: 'Name a single element (for example, "the logo"), or switch to All layers.' })
          return
        }
        // One layer: only the named element comes off, over the filled background (the same sentence as Photoshop)
        await split(msg.mode === 'one' ? hub.oneLayerHint(msg.hint) : msg.hint || '', splitSignal)
      } catch (e) {
        const cancelled = e instanceof hub.CancelledError
        if (hub.isDisconnected(e)) return signedOut(DISCONNECTED)
        post({ type: 'failed', text: cancelled ? 'Cancelled' : hub.isOutOfCredits(e) ? 'Not enough credits' : 'Split failed', sub: cancelled ? 'Nothing was charged.' : safe(e), outOfCredits: hub.isOutOfCredits(e) })
      } finally {
        splitSignal = null
        showAccount()
      }
    }
  })

  win.once('ready-to-show', () => win.show())
  win.loadURL(require('./panel.html'))

  try {
    const mode = Settings.settingForKey(MODE_KEY)
    if (mode === 'one' || mode === 'all') post({ type: 'mode', mode })
  } catch (e) {
    // the panel starts in One layer
  }
  showAccount()
}
