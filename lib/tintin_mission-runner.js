'use strict'
// Mineflayer runner for Tintin ONLY: daily crops, fishing and
// 20:00 rewards claim. Config in ./tintin_mission.js
//
// Usage from bot.js (after the bot object exists):
//   const { createMissionRunner } = require('./lib/tintin_mission-runner')
//   const missions = createMissionRunner({
//     getBot: () => bot, isLoggedOut: () => loggedOut,
//     username: 'Tintin', log,
//     notify: (msg) => sendToDiscord(msg)
//   })
//   missions.start()
//   // panel test: missions.runNow('crops' | 'fish' | 'claim')
//
// Safety: one mission at a time; busy/offline/logged-out at fire time =
// skipped that day, logged, never queued. No jumping (farmland-safe).
// Deposit carrots-only / fish-only, lowest chest first, next when full.
// Return: /home afk.

const {
  CROP,
  FISHING,
  CLAIM,
  RETURN_HOME_NAME,
  profileFor,
  cropTiles,
  isMatureCarrot,
  isFishItem,
  msUntilNextDhakaTime,
  returnCommand
} = require('./tintin_mission')

function sleep (ms) { return new Promise((r) => setTimeout(r, ms)) }

function createMissionRunner (opts) {
  const getBot = opts.getBot
  const isLoggedOut = opts.isLoggedOut || (() => false)
  const log = opts.log || ((m) => console.log(m))
  const notify = opts.notify || (() => {})
  const profile = profileFor(opts.username)
  const returnHomeName = opts.returnHomeName || RETURN_HOME_NAME

  let busy = false
  let generation = 0 // bumped by stop() so a running mission aborts
  const timers = []

  function say (bot, text) { bot.chat(text) }

  function report (msg) {
    log('Missions: ' + msg)
    try { notify('🌾 ' + msg) } catch (e) { /* panel is optional */ }
  }

  function alive (bot, gen) {
    return gen === generation && bot && bot.entity && getBot() === bot && !isLoggedOut()
  }

  // Wait until the bot is within `radius` blocks (horizontal) of a point,
  // e.g. after /home crops teleports it. Returns false on timeout.
  async function waitNear (bot, point, radius, timeoutMs, gen) {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if (!alive(bot, gen)) return false
      const p = bot.entity.position
      const dx = p.x - (point.x + 0.5)
      const dz = p.z - (point.z + 0.5)
      if (dx * dx + dz * dz <= radius * radius) return true
      await sleep(250)
    }
    return false
  }

  // Simple steering walk (no pathfinder dependency): face the target tile
  // centre and walk forward, re-aiming as we go. No jumping, so farmland
  // is never trampled and slabs are stepped up automatically.
  async function walkTo (bot, x, z, gen, timeoutMs) {
    const deadline = Date.now() + (timeoutMs || 15000)
    let lastDist = Infinity
    let stuckSince = Date.now()
    try {
      while (Date.now() < deadline) {
        if (!alive(bot, gen)) return false
        const p = bot.entity.position
        const dx = (x + 0.5) - p.x
        const dz = (z + 0.5) - p.z
        const dist = Math.hypot(dx, dz)
        if (dist < 0.3) return true
        if (dist < lastDist - 0.05) { lastDist = dist; stuckSince = Date.now() }
        if (Date.now() - stuckSince > 4000) return false // blocked
        const target = p.clone()
        target.set(x + 0.5, p.y, z + 0.5)
        try { await bot.lookAt(target, true) } catch (e) { /* keep walking */ }
        bot.setControlState('forward', true)
        await sleep(120)
      }
      return false
    } finally {
      try { bot.setControlState('forward', false) } catch (e) { /* offline */ }
    }
  }

  function blockAt (bot, x, y, z) {
    const origin = bot.entity.position.floored()
    return bot.blockAt(origin.offset(x - origin.x, y - origin.y, z - origin.z))
  }

  async function equipItem (bot, name) {
    const item = bot.inventory.items().find((it) => it.name === name)
    if (!item) return false
    if (bot.heldItem && bot.heldItem.name === name) return true
    try { await bot.equip(item, 'hand'); return true } catch (e) { return false }
  }

  // Chests near a stand point, lowest first (Y75 before Y76), then nearest.
  // Covers the crop farm's 4 chest spots and the fishing farm's chests
  // without hardcoding their exact coordinates.
  function findChests (bot, stand) {
    let positions = []
    try {
      positions = bot.findBlocks({
        matching: (block) => block && (block.name === 'chest' || block.name === 'trapped_chest'),
        maxDistance: 5,
        count: 16
      }) || []
    } catch (e) { positions = [] }
    return positions
      .map((pos) => bot.blockAt(pos))
      .filter(Boolean)
      .sort((a, b) =>
        (a.position.y - b.position.y) ||
        (a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position)))
      .filter((block, i, arr) =>
        arr.findIndex((b) => b.position.equals(block.position)) === i)
  }

  // Move every inventory item matching `wanted(name)` into the chests near
  // `stand`, trying the next chest when one is full. Returns counts.
  async function depositItems (bot, stand, wanted, gen) {
    const chests = findChests(bot, stand)
    if (!chests.length) {
      report('no chest found near the stand point, deposit skipped.')
      return { deposited: 0, left: countWanted(bot, wanted) }
    }
    let deposited = 0
    for (const chestBlock of chests) {
      if (!alive(bot, gen)) break
      if (countWanted(bot, wanted) === 0) break
      // Stand next to the chest if it is out of easy reach.
      if (bot.entity.position.distanceTo(chestBlock.position) > 4) {
        await walkTo(bot, stand.x, stand.z, gen)
      }
      let container = null
      try {
        container = await bot.openContainer(chestBlock)
      } catch (e) {
        report('could not open chest at ' + chestBlock.position + ': ' + e.message)
        continue
      }
      try {
        for (const item of bot.inventory.items().filter((it) => wanted(it.name))) {
          if (!alive(bot, gen)) break
          try {
            await container.deposit(item.type, null, item.count)
            deposited += item.count
          } catch (e) {
            // Chest full (or item rejected): move on to the next chest.
            log('Missions: deposit into chest at ' + chestBlock.position +
              ' stopped: ' + e.message)
            break
          }
          await sleep(150)
        }
      } finally {
        try { container.close() } catch (e) { /* already closed */ }
      }
      await sleep(300)
    }
    return { deposited, left: countWanted(bot, wanted) }
  }

  function countWanted (bot, wanted) {
    return bot.inventory.items()
      .filter((it) => wanted(it.name))
      .reduce((sum, it) => sum + it.count, 0)
  }

  async function goHome (bot, homeName, stand, gen) {
    say(bot, '/home ' + homeName)
    const arrived = await waitNear(bot, stand, 3, 30000, gen)
    if (!arrived) {
      report('/home ' + homeName + ' did not arrive near ' +
        stand.x + ',' + stand.y + ',' + stand.z + ', mission aborted.')
      return false
    }
    await sleep(1000) // let chunks/entities settle
    // Walk onto the exact stand tile so chest scanning/reach is stable.
    await walkTo(bot, stand.x, stand.z, gen)
    return alive(bot, gen)
  }

  async function returnToBase (bot, gen) {
    const cmd = returnCommand(profile, returnHomeName)
    if (!cmd) {
      report('no return command configured, staying at the farm.')
      return false
    }
    say(bot, cmd)
    await sleep(2000)
    return true
  }

  /* ---------------- crops ---------------- */

  async function runCrops (bot, gen) {
    if (!await goHome(bot, CROP.homeName, CROP.stand, gen)) return
    let harvested = 0
    let replanted = 0
    let skipped = 0
    for (const tile of cropTiles()) {
      if (!alive(bot, gen)) return
      // Work the tile from its west neighbour so the bot never stands on
      // the tile it is replanting.
      const standX = tile.x - 1
      if (!await walkTo(bot, standX, tile.z, gen)) { skipped++; continue }
      let block = blockAt(bot, tile.x, CROP.cropY, tile.z)
      if (block && block.name === CROP.blockName) {
        if (!isMatureCarrot(block)) { skipped++; continue } // still growing
        try {
          await bot.lookAt(block.position.offset(0.5, 0.5, 0.5), true)
          await bot.dig(block)
          harvested++
        } catch (e) {
          skipped++
          continue
        }
        // Step onto the tile briefly to pick up the dropped carrots,
        // then step back west to replant.
        await walkTo(bot, tile.x, tile.z, gen, 6000)
        await sleep(350)
        await walkTo(bot, standX, tile.z, gen, 6000)
      } else if (block && block.name !== 'air' && block.name !== 'cave_air') {
        skipped++ // something unexpected on the tile, leave it alone
        continue
      }
      // Replant (also fills tiles that were empty).
      block = blockAt(bot, tile.x, CROP.cropY, tile.z)
      if (block && (block.name === 'air' || block.name === 'cave_air')) {
        const farmland = blockAt(bot, tile.x, CROP.farmlandY, tile.z)
        if (!farmland || farmland.name !== 'farmland') { skipped++; continue }
        if (!await equipItem(bot, CROP.itemName)) {
          report('no carrot in inventory to replant with, stopping replant.')
          break
        }
        try {
          const up = farmland.position.offset(0, 1, 0).minus(farmland.position)
          await bot.placeBlock(farmland, up)
          replanted++
        } catch (e) {
          skipped++
        }
        await sleep(150)
      }
    }
    report('crops done: harvested ' + harvested + ', replanted ' + replanted +
      ', skipped ' + skipped + ' of 81 tiles.')
    await walkTo(bot, CROP.stand.x, CROP.stand.z, gen)
    const dep = await depositItems(bot, CROP.stand, (n) => n === CROP.itemName, gen)
    report('carrots deposited: ' + dep.deposited + ', left in inventory: ' + dep.left + '.')
    await returnToBase(bot, gen)
  }

  /* ---------------- fishing ---------------- */

  // Pick a water block to cast at: 3-5 blocks away horizontally, near the
  // bot's level, so the bobber lands in open water in front of the stand.
  function findCastTarget (bot) {
    let positions = []
    try {
      positions = bot.findBlocks({
        matching: (block) => block && block.name === 'water',
        maxDistance: 7,
        count: 64
      }) || []
    } catch (e) { positions = [] }
    const p = bot.entity.position
    const candidates = positions
      .map((pos) => bot.blockAt(pos))
      .filter(Boolean)
      .map((block) => ({
        block,
        horizontal: Math.hypot(block.position.x + 0.5 - p.x, block.position.z + 0.5 - p.z),
        dy: Math.abs(block.position.y - Math.floor(p.y))
      }))
      .filter((c) => c.horizontal >= 2.5 && c.horizontal <= 5.5 && c.dy <= 2)
      .sort((a, b) => Math.abs(a.horizontal - 4) - Math.abs(b.horizontal - 4))
    return candidates.length ? candidates[0].block : null
  }

  async function runFish (bot, gen) {
    if (!await goHome(bot, FISHING.homeName, FISHING.stand, gen)) return
    if (!await equipItem(bot, 'fishing_rod')) {
      report('no fishing_rod in inventory, fishing aborted.')
      await returnToBase(bot, gen)
      return
    }
    let caught = 0
    let attempts = 0
    while (caught < FISHING.targetCatches && attempts < FISHING.maxAttempts) {
      if (!alive(bot, gen)) return
      attempts++
      const target = findCastTarget(bot)
      if (!target) {
        report('no water found in front of the fishing stand, fishing aborted.')
        break
      }
      try {
        await bot.lookAt(target.position.offset(0.5, 0.9, 0.5), true)
      } catch (e) { /* cast anyway */ }
      try {
        // bot.fish() casts, waits for the bite and reels in.
        await Promise.race([
          bot.fish(),
          sleep(FISHING.castTimeoutMs).then(() => { throw new Error('cast timeout') })
        ])
        caught++
        log('Missions: fish caught ' + caught + '/' + FISHING.targetCatches + '.')
      } catch (e) {
        log('Missions: fishing attempt ' + attempts + ' failed: ' + e.message)
        // Reel in if a cast is still out, then try again.
        try { bot.activateItem() } catch (err) { /* nothing cast */ }
        await sleep(1000)
      }
      await sleep(600) // pickup + settle between casts
    }
    report('fishing done: caught ' + caught + '/' + FISHING.targetCatches +
      ' in ' + attempts + ' attempt(s).')
    const dep = await depositItems(bot, FISHING.stand, isFishItem, gen)
    report('fish deposited: ' + dep.deposited + ', left in inventory: ' + dep.left + '.')
    await returnToBase(bot, gen)
  }


  /* ---------------- daily claim 20:00 ---------------- */

  // Wait for a GUI window to open (or already be open). Resolves the
  // window or null on timeout.
  function waitWindow (bot, gen, timeoutMs) {
    if (bot.currentWindow) return Promise.resolve(bot.currentWindow)
    return new Promise((resolve) => {
      const timer = setTimeout(() => { cleanup(); resolve(bot.currentWindow || null) }, timeoutMs)
      function onOpen (window) { cleanup(); resolve(window) }
      function cleanup () { clearTimeout(timer); bot.removeListener('windowOpen', onOpen) }
      bot.once('windowOpen', onOpen)
    })
  }

  async function runClaim (bot, gen) {
    say(bot, CLAIM.command)
    let window = await waitWindow(bot, gen, CLAIM.windowTimeoutMs)
    if (!window) { report('claim: /shard GUI did not open, aborted.'); return }
    await sleep(800)
    for (const slot of CLAIM.slots) {
      if (!alive(bot, gen)) return
      window = bot.currentWindow || await waitWindow(bot, gen, CLAIM.windowTimeoutMs)
      if (!window) { report('claim: GUI closed before slot ' + slot + ', aborted.'); return }
      try {
        await bot.clickWindow(slot, 0, 0)
        log('Missions: claim clicked slot ' + slot + '.')
      } catch (e) {
        report('claim: click slot ' + slot + ' failed: ' + e.message)
        return
      }
      await sleep(CLAIM.clickDelayMs)
    }
    // Slot 32 is the close button; make sure nothing is left open.
    try { if (bot.currentWindow) bot.closeWindow(bot.currentWindow) } catch (e) { /* closed */ }
    report('claim done: /shard slots ' + CLAIM.slots.join(',') + ' clicked.')
  }

  /* ---------------- scheduling ---------------- */

  async function runMission (kind) {
    const bot = getBot()
    if (busy) { report(kind + ' skipped: another mission is running.'); return false }
    if (isLoggedOut() || !bot || !bot.entity) {
      report(kind + ' skipped: bot is offline/logged out.')
      return false
    }
    busy = true
    const gen = generation
    report(kind + ' mission starting for ' + (profile ? profile.username : opts.username) + '.')
    try {
      if (kind === 'crops') await runCrops(bot, gen)
      else if (kind === 'fish') await runFish(bot, gen)
      else if (kind === 'claim') await runClaim(bot, gen)
      else { report('unknown mission: ' + kind); return false }
      return true
    } catch (e) {
      report(kind + ' mission error: ' + e.message)
      return false
    } finally {
      busy = false
      try { bot.setControlState('forward', false) } catch (e) { /* offline */ }
    }
  }

  function armTimer (kind) {
    const t = profile.times[kind]
    const delay = msUntilNextDhakaTime(t.hour, t.minute)
    const when = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Dhaka', dateStyle: 'medium', timeStyle: 'short'
    }).format(new Date(Date.now() + delay))
    log('Missions: next ' + kind + ' at ' +
      String(t.hour).padStart(2, '0') + ':' + String(t.minute).padStart(2, '0') +
      ' Asia/Dhaka (' + when + ').')
    const timer = setTimeout(() => {
      runMission(kind).finally(() => armTimer(kind))
    }, delay)
    timers.push(timer)
  }

  function start () {
    if (!profile) {
      log('Missions: this file is for Tintin only, got "' + opts.username + '", missions disabled.')
      return false
    }
    armTimer('crops')
    armTimer('fish')
    armTimer('claim')
    return true
  }

  function stop () {
    generation++
    while (timers.length) clearTimeout(timers.pop())
  }

  return { start, stop, runNow: runMission, isBusy: () => busy, profile }
}

module.exports = { createMissionRunner }
