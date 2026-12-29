'use strict'
// Digging-state-survives-reconnect test.
//
// Uses a fake mineflayer bot object injected through bot.js test hooks —
// no server connection. Verifies the state machine:
//   1. digging ON + disconnect  -> state stays ON, loop is killed
//   2. rejoin + resume call    -> loop relaunches on the NEW bot instance
//   3. explicit stop           -> state OFF, resume does nothing
// Requires dependencies installed (bot.js requires mineflayer).
// Run: node test/digging-resume.test.js
const assert = require('assert')
const botModule = require('../bot.js')

function fakeBot (name) {
  return {
    username: name,
    entity: {
      yaw: 0.3, // slightly off north — loop must snap it
      position: {
        x: 100.5, y: 64, z: 200.5,
        floored () { return { x: 100, y: 64, z: 200, offset: (dx, dy, dz) => ({ x: 100 + dx, y: 64 + dy, z: 200 + dz }) } }
      }
    },
    inventory: { items: () => [], slots: [], emptySlotCount: () => 10 },
    heldItem: null,
    blockAt: () => ({ name: 'air', position: { offset: () => ({}) } }),
    look: async () => {},
    lookAt: async () => {},
    canDigBlock: () => false,
    stopDigging: () => {},
    chat: () => {}
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function main () {
  let passed = 0
  const check = (name, fn) => { fn(); passed++; console.log(`ok ${passed} - ${name}`) }

  // 1. Start digging on connection A.
  const botA = fakeBot('FakeBot')
  botModule._setBotForTest(botA)
  check('startDigging turns state ON and launches loop on bot A', () => {
    assert.strictEqual(botModule.startDigging('test'), true)
    assert.strictEqual(botModule.isDiggingOn(), true)
    assert.strictEqual(botModule._diggingLoopFor(), botA)
  })

  // 2. Disconnect (kick / internet error / server restart).
  botModule._handleDisconnectForTest()
  botModule._setBotForTest(null)
  check('disconnect keeps digging state ON but kills the loop', () => {
    assert.strictEqual(botModule.isDiggingOn(), true)
    assert.strictEqual(botModule._diggingLoopFor(), null)
  })
  await sleep(400) // let the old loop observe the generation bump and exit

  // 3. Rejoin as a NEW bot instance, login completes -> auto-resume.
  const botB = fakeBot('FakeBot')
  botModule._setBotForTest(botB)
  check('resume after rejoin relaunches loop on bot B without a new command', () => {
    assert.strictEqual(botModule.resumeDiggingIfWanted('test login'), true)
    assert.strictEqual(botModule.isDiggingOn(), true)
    assert.strictEqual(botModule._diggingLoopFor(), botB)
  })
  check('second resume call is a no-op (loop already running)', () => {
    assert.strictEqual(botModule.resumeDiggingIfWanted('test again'), true)
    assert.strictEqual(botModule._diggingLoopFor(), botB)
  })

  // 4. Explicit toggle-off clears the state for good.
  check('explicit stop turns state OFF', () => {
    assert.strictEqual(botModule.stopDigging('test'), true)
    assert.strictEqual(botModule.isDiggingOn(), false)
    assert.strictEqual(botModule._diggingLoopFor(), null)
  })
  check('resume after explicit stop does nothing', () => {
    assert.strictEqual(botModule.resumeDiggingIfWanted('test after stop'), false)
    assert.strictEqual(botModule._diggingLoopFor(), null)
  })

  await sleep(400) // let loops exit cleanly
  console.log(`\nAll ${passed} digging-resume tests passed.`)
}

main().then(() => process.exit(0)).catch((e) => {
  console.error('FAILED:', e)
  process.exit(1)
})
