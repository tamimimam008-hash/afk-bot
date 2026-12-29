'use strict'
// XP-bottle pickaxe repair tests.
//
// Fake mineflayer bot (same style as test/digging-resume.test.js): digging
// consumes 1 durability per dig; throwing a bottle repairs the pickaxe
// by a fixed amount when `mending` is true. Discord mentions are
// captured through a fake channel. No server connection.
// Run: node test/pickaxe-repair.test.js
const assert = require('assert')
const botModule = require('../bot.js')
const { remainingDurability } = require('../lib/panel-commands')

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function waitFor (cond, what, timeoutMs = 5000) {
  const start = Date.now()
  while (!cond()) {
    if (Date.now() - start > timeoutMs) throw new Error('timeout waiting for: ' + what)
    await sleep(5)
  }
}

function makeFakeBot ({ pickaxeRemaining, pickaxeMax = 100, bottles, repairPerBottle = 10, mending = true }) {
  const pickaxe = {
    name: 'diamond_pickaxe',
    count: 1,
    maxDurability: pickaxeMax,
    durabilityUsed: pickaxeMax - pickaxeRemaining
  }
  const bottleStack = { name: 'experience_bottle', count: bottles }
  const items = [pickaxe]
  if (bottles > 0) items.push(bottleStack)
  const state = { digs: 0, bottlesThrown: 0, reachedFull: false, durabilityAtFirstDig: null }
  const bot = {
    username: 'FakeBot',
    entity: {
      yaw: 0.1,
      position: {
        x: 100.5, y: 64, z: 200.5,
        floored () {
          return { x: 100, y: 64, z: 200, offset: (dx, dy, dz) => ({ x: 100 + dx, y: 64 + dy, z: 200 + dz }) }
        }
      }
    },
    inventory: {
      items: () => items.filter((i) => i.count > 0),
      slots: [],
      emptySlotCount: () => 10
    },
    heldItem: pickaxe,
    blockAt: () => ({ name: 'stone', position: { offset: (x, y, z) => ({ x: 100 + x, y: 65 + y, z: 199 + z }) } }),
    look: async () => {},
    lookAt: async () => {},
    canDigBlock: () => true,
    dig: async () => {
      state.digs++
      if (state.durabilityAtFirstDig === null) {
        state.durabilityAtFirstDig = pickaxe.maxDurability - pickaxe.durabilityUsed
      }
      pickaxe.durabilityUsed = Math.min(pickaxe.maxDurability, pickaxe.durabilityUsed + 1)
      await sleep(2)
    },
    equip: async (item) => { bot.heldItem = item },
    activateItem: () => {
      if (!bot.heldItem || bot.heldItem.name !== 'experience_bottle') {
        throw new Error('no XP bottle in hand')
      }
      bottleStack.count--
      state.bottlesThrown++
      if (mending) {
        pickaxe.durabilityUsed = Math.max(0, pickaxe.durabilityUsed - repairPerBottle)
        if (pickaxe.durabilityUsed === 0) state.reachedFull = true
      }
      if (bottleStack.count <= 0 && bot.heldItem === bottleStack) bot.heldItem = null
    },
    stopDigging: () => {},
    chat: () => {}
  }
  return { bot, pickaxe, bottleStack, state }
}

let mentions = []
function freshChannel () {
  mentions = []
  botModule._setDiscordChannelForTest({
    send: async (text) => { mentions.push(String(text)) }
  })
}

async function cleanup () {
  botModule.stopDigging('test-cleanup')
  botModule._setBotForTest(null)
  await sleep(80) // let any loop observe the generation bump and exit
}

async function main () {
  let passed = 0
  const check = (name, fn) => { fn(); passed++; console.log(`ok ${passed} - ${name}`) }
  botModule._setRepairTimingForTest({ throwDelayMs: 1, absorbWaitMs: 5, recheckWaitMs: 5 })

  // Pure helper.
  check('remainingDurability reads prismarine item fields, null when unknown', () => {
    assert.strictEqual(remainingDurability({ maxDurability: 1561, durabilityUsed: 100 }), 1461)
    assert.strictEqual(remainingDurability({ maxDurability: 100, durabilityUsed: 100 }), 0)
    assert.strictEqual(remainingDurability({ name: 'cobblestone' }), null)
    assert.strictEqual(remainingDurability(null), null)
  })

  // 1. Durability hits 15 while digging -> repair to full -> digging resumes.
  {
    freshChannel()
    const { bot, state } = makeFakeBot({ pickaxeRemaining: 16, bottles: 64, repairPerBottle: 10 })
    botModule._setBotForTest(bot)
    botModule.startDigging('test')
    await waitFor(() => state.reachedFull && state.digs >= 4, 'full repair then resumed digging')
    check('durability <=15 pauses digging, bottles repair to full, digging resumes', () => {
      assert.strictEqual(state.reachedFull, true)
      assert.ok(state.bottlesThrown >= 9, `expected >=9 bottles, threw ${state.bottlesThrown}`)
      assert.strictEqual(botModule.isDiggingOn(), true)
      assert.strictEqual(mentions.length, 0)
    })
    await cleanup()
  }

  // 2. No Mending: no gain after first 5 bottles -> stop + mention, no waste.
  {
    freshChannel()
    const { bot, state } = makeFakeBot({ pickaxeRemaining: 15, bottles: 64, mending: false })
    botModule._setBotForTest(bot)
    botModule.startDigging('test')
    await waitFor(() => !botModule.isDiggingOn(), 'digging stops when repair does not work')
    check('no durability gain after 5 bottles stops digging and mentions Tamim', () => {
      assert.strictEqual(state.bottlesThrown, 5)
      assert.strictEqual(state.digs, 0)
      assert.strictEqual(mentions.length, 1)
      assert.ok(mentions[0].includes('<@992369874909278250>'), mentions[0])
      assert.ok(/Mending/.test(mentions[0]), mentions[0])
    })
    await cleanup()
  }

  // 3. Bottles run out above 15 -> resume digging, no mention.
  {
    freshChannel()
    const { bot, state } = makeFakeBot({ pickaxeRemaining: 15, bottles: 3, repairPerBottle: 10 })
    botModule._setBotForTest(bot)
    botModule.startDigging('test')
    await waitFor(() => state.digs >= 2, 'digging resumes after bottles run out above 15')
    check('bottles out but durability above 15 resumes digging', () => {
      assert.strictEqual(state.bottlesThrown, 3)
      assert.strictEqual(botModule.isDiggingOn(), true)
      assert.strictEqual(mentions.length, 0)
    })
    await cleanup()
  }

  // 4. Bottles run out still <=15 -> stop + mention.
  {
    freshChannel()
    const { bot, state } = makeFakeBot({ pickaxeRemaining: 10, bottles: 2, repairPerBottle: 2 })
    botModule._setBotForTest(bot)
    botModule.startDigging('test')
    await waitFor(() => !botModule.isDiggingOn(), 'digging stops when bottles finish low')
    check('bottles out at <=15 stops digging and mentions Tamim', () => {
      assert.strictEqual(state.bottlesThrown, 2)
      assert.strictEqual(state.digs, 0)
      assert.strictEqual(mentions.length, 1)
      assert.ok(mentions[0].includes('<@992369874909278250>'), mentions[0])
      assert.ok(/XP bottles are finished/.test(mentions[0]), mentions[0])
    })
    await cleanup()
  }

  // 4b. No bottles at all at <=15 -> stop + mention immediately.
  {
    freshChannel()
    const { bot, state } = makeFakeBot({ pickaxeRemaining: 15, bottles: 0 })
    botModule._setBotForTest(bot)
    botModule.startDigging('test')
    await waitFor(() => !botModule.isDiggingOn(), 'digging stops with zero bottles')
    check('zero bottles at <=15 stops digging and mentions Tamim', () => {
      assert.strictEqual(state.bottlesThrown, 0)
      assert.strictEqual(state.digs, 0)
      assert.strictEqual(mentions.length, 1)
      assert.ok(/XP bottles are finished/.test(mentions[0]), mentions[0])
    })
    await cleanup()
  }

  // 5. Toggle off mid-repair aborts the repair loop.
  {
    freshChannel()
    botModule._setRepairTimingForTest({ throwDelayMs: 5, absorbWaitMs: 40, recheckWaitMs: 40 })
    const { bot, state } = makeFakeBot({ pickaxeRemaining: 15, bottles: 64, repairPerBottle: 1 })
    botModule._setBotForTest(bot)
    botModule.startDigging('test')
    await waitFor(() => state.bottlesThrown >= 5, 'repair in progress')
    botModule.stopDigging('test-toggle-off')
    const thrownAtStop = state.bottlesThrown
    await sleep(250)
    check('toggle off mid-repair aborts repair cleanly', () => {
      assert.strictEqual(botModule.isDiggingOn(), false)
      assert.ok(state.bottlesThrown <= thrownAtStop + 1,
        `bottles kept being thrown after stop: ${thrownAtStop} -> ${state.bottlesThrown}`)
      assert.strictEqual(mentions.length, 0)
    })
    botModule._setRepairTimingForTest({ throwDelayMs: 1, absorbWaitMs: 5, recheckWaitMs: 5 })
    await cleanup()
  }

  // 6. Reconnect resume with low durability repairs before first dig.
  {
    freshChannel()
    const a = makeFakeBot({ pickaxeRemaining: 50, bottles: 64 })
    botModule._setBotForTest(a.bot)
    botModule.startDigging('test')
    await waitFor(() => a.state.digs >= 1, 'bot A digging')
    botModule._handleDisconnectForTest()
    botModule._setBotForTest(null)
    await sleep(80)
    assert.strictEqual(botModule.isDiggingOn(), true)
    const b = makeFakeBot({ pickaxeRemaining: 10, bottles: 64, repairPerBottle: 10 })
    botModule._setBotForTest(b.bot)
    assert.strictEqual(botModule.resumeDiggingIfWanted('test login'), true)
    await waitFor(() => b.state.digs >= 1, 'bot B digs after resume')
    check('resume after reconnect repairs first when durability is low', () => {
      assert.ok(b.state.bottlesThrown > 0)
      assert.ok(b.state.durabilityAtFirstDig > 15,
        `first dig at durability ${b.state.durabilityAtFirstDig}, expected >15`)
      assert.strictEqual(botModule.isDiggingOn(), true)
      assert.strictEqual(mentions.length, 0)
    })
    await cleanup()
  }

  console.log(`\nAll ${passed} pickaxe-repair tests passed.`)
}

main().then(() => process.exit(0)).catch((e) => {
  console.error('FAILED:', e)
  process.exit(1)
})
