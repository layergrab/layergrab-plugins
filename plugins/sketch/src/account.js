import Settings from 'sketch/settings'
import { setTimeout as skpmSetTimeout } from '@skpm/timers/timeout'

// hub.js waits with setTimeout; Sketch's runtime does not guarantee one.
if (typeof globalThis.setTimeout !== 'function') globalThis.setTimeout = skpmSetTimeout

const KEY_NAME = 'layergrab-key'
export const CLIENT_NAME = 'LayerGrab for Sketch'
export const SOURCE = 'sketch'
export const DISCONNECTED = 'You were signed out from layergrab.com. Log in again to keep splitting.'

// Required lazily so a load failure reaches a dialog instead of dying silently.
export const hubClient = () => require('../../../packages/core/hub.js')

/**
 * The saved key. Settings.settingForKey JSON-parses the stored value and its
 * parse error quotes the raw value, which is the key itself; that error must
 * never reach a dialog, so it is swallowed and the raw string read directly.
 */
export function readKey() {
  try {
    const v = Settings.settingForKey(KEY_NAME)
    if (typeof v === 'string' && v.trim()) return v.trim()
  } catch (e) {
    // fall through — never rethrow, the message contains the key
  }
  try {
    const id = __command.pluginBundle().identifier()
    const raw = NSUserDefaults.alloc().initWithSuiteName(`plugin.sketch.${id}`).stringForKey(KEY_NAME)
    return raw ? String(raw).replace(/^"|"$/g, '').trim() : ''
  } catch (e) {
    return ''
  }
}

// Stored in Sketch's plugin settings (this Mac's user defaults). The key only
// splits images on the user's own credits and can be removed from the website.
export const saveKey = (key) => Settings.setSettingForKey(KEY_NAME, key)
export const clearKey = () => Settings.setSettingForKey(KEY_NAME, '')
