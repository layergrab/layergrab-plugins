// pollTask's wait ceiling: the plugins keep the 6-minute default, the runner passes a longer one,
// and a timeout is marked so the runner does not resubmit a task that is still running (2026-11-07).

const test = require('node:test')
const assert = require('node:assert/strict')
const { pollTask } = require('../api.js')

const realSetTimeout = global.setTimeout
const realNow = Date.now

// Every poll costs one simulated minute; the upstream task never finishes.
function slowUpstream() {
  let now = 1_000_000
  let polls = 0
  Date.now = () => now
  global.setTimeout = (fn) => realSetTimeout(fn, 0)
  global.fetch = async () => {
    polls += 1
    now += 60_000
    return { status: 200, ok: true, json: async () => ({ code: 200, data: { state: 'generating' } }) }
  }
  return () => polls
}

test.afterEach(() => {
  Date.now = realNow
  global.setTimeout = realSetTimeout
  delete global.fetch
})

test('pollTask gives up after 6 minutes by default and marks the error as a timeout', async () => {
  const polls = slowUpstream()
  await assert.rejects(pollTask({ apiKey: 'k', taskId: 't' }), (e) => e.timeout === true && /unusually long/.test(e.message))
  assert.equal(polls(), 7)
})

test('pollTask waits as long as the caller asks', async () => {
  const polls = slowUpstream()
  await assert.rejects(pollTask({ apiKey: 'k', taskId: 't', timeoutMs: 13 * 60_000 }), (e) => e.timeout === true)
  assert.equal(polls(), 14)
})

test('an upstream failure is not marked as a timeout', async () => {
  global.setTimeout = (fn) => realSetTimeout(fn, 0)
  global.fetch = async () => ({ status: 200, ok: true, json: async () => ({ code: 200, data: { state: 'failed', failMsg: 'boom' } }) })
  await assert.rejects(pollTask({ apiKey: 'k', taskId: 't', timeoutMs: 13 * 60_000 }), (e) => !e.timeout && e.message === 'boom')
})
