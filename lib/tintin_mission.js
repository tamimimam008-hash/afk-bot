'use strict'
// Daily missions config for Tintin ONLY (separate file per bot,
// Rafi's order 2027-01-01). Pure config + helpers, dependency-free.
// Crop farm: stand -5517,75,-5763 (sethome "crops"), 9x9 carrots
//   X -5515..-5507, Z -5766..-5758, farmland Y74, carrots Y75.
// Fishing: stand -5504,75,-5763 (sethome "fish"), 15 catches safety.
// Return: /home afk (lowercase, Rafi confirmed).
// Daily claim 20:00 Asia/Dhaka: /shard then GUI slots in order below.

const CROP = {
  homeName: 'crops',
  stand: { x: -5517, y: 75, z: -5763 },
  minX: -5515,
  maxX: -5507,
  minZ: -5766,
  maxZ: -5758,
  farmlandY: 74,
  cropY: 75,
  itemName: 'carrot',
  blockName: 'carrots',
  matureAge: 7 // carrots age 0..7, 7 = fully grown
}

const FISHING = {
  homeName: 'fish',
  stand: { x: -5504, y: 75, z: -5763 },
  targetCatches: 15, // safety count (mission needs 12)
  maxAttempts: 30,
  castTimeoutMs: 90 * 1000
}

const RETURN_HOME_NAME = 'afk' // lowercase afk

// Daily schedule, Asia/Dhaka, for Tintin only.
const PROFILE = {
  username: 'Tintin',
  returnMode: 'home',
  returnHomeName: RETURN_HOME_NAME,
  times: {
    crops: { hour: 9, minute: 0 },
    fish: { hour: 10, minute: 0 },
    claim: { hour: 20, minute: 0 }
  }
}

// Daily rewards claim (20:00 Asia/Dhaka): send /shard, then click these
// GUI slots in this exact order (Rafi tested the order himself).
// Rafi counted first slot as 1: 11 daily-login list, 14 claim, 28 back,
// 12 daily quest, 17 playtime claim, 15 crops claim, 13 fishing claim,
// 12 mob-hunt claim, 32 close. (His 16 kill-2-players is skipped;
// ore 11 inside quest menu is on hold, not clicked.)
// Mineflayer slots start at 0, so each click below is Rafi's number - 1.
const CLAIM = {
  command: '/shard',
  slots: [10, 13, 27, 11, 16, 14, 12, 11, 31],
  clickDelayMs: 1200,
  windowTimeoutMs: 10000
}

function profileFor (username) {
  if (!username) return PROFILE
  return String(username).trim().toLowerCase() === PROFILE.username.toLowerCase() ? PROFILE : null
}

// All 81 crop tiles in harvest order: column by column (west to east),
// serpentine within a column so the bot walks the shortest path. The bot
// works each tile from its west neighbour (see mission-runner.js), which
// for the first column is the slab strip in front of the stand point.
function cropTiles () {
  const tiles = []
  let column = 0
  for (let x = CROP.minX; x <= CROP.maxX; x++, column++) {
    const zs = []
    for (let z = CROP.minZ; z <= CROP.maxZ; z++) zs.push(z)
    if (column % 2 === 1) zs.reverse()
    for (const z of zs) tiles.push({ x, y: CROP.cropY, z })
  }
  return tiles
}

function isMatureCarrot (block) {
  if (!block || block.name !== CROP.blockName) return false
  let age = null
  try {
    const props = typeof block.getProperties === 'function' ? block.getProperties() : null
    if (props && props.age != null) age = Number(props.age)
  } catch (e) { /* fall through to metadata */ }
  if (age == null && Number.isFinite(block.metadata)) age = block.metadata
  return age != null && age >= CROP.matureAge
}

// Items the fishing mission deposits in the chest. The rod stays in the
// inventory; treasure/junk from fishing is kept for now (Rafi to decide).
const FISH_ITEMS = ['cod', 'salmon', 'tropical_fish', 'pufferfish']
function isFishItem (name) {
  return FISH_ITEMS.includes(name)
}

// Milliseconds from `now` until the next HH:MM in Asia/Dhaka. Exactly
// HH:MM:00 counts as tomorrow, so a bot starting at/after its mission
// time never runs immediately — it waits for the next day (same rule as
// the midnight shard withdraw). Asia/Dhaka has no DST, a day is 24h.
function msUntilNextDhakaTime (hour, minute, now) {
  const at = now instanceof Date ? now : new Date(now == null ? Date.now() : now)
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Dhaka',
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  }).formatToParts(at)
  const get = (type) => Number(parts.find((p) => p.type === type).value)
  const nowMs = (((get('hour') % 24) * 60 + get('minute')) * 60 + get('second')) * 1000 +
    at.getMilliseconds()
  const targetMs = (hour * 60 + minute) * 1000 * 60
  const DAY_MS = 24 * 60 * 60 * 1000
  const diff = targetMs - nowMs
  return diff > 0 ? diff : diff + DAY_MS
}

// The chat command that sends this bot back to its AFK spot.
function returnCommand (profile, returnHomeName) {
  if (!profile) return null
  if (profile.returnMode === 'back') return '/back'
  const name = String(returnHomeName || RETURN_HOME_NAME || '').trim()
  if (!name) return null
  return '/home ' + name
}

module.exports = {
  CROP,
  FISHING,
  PROFILE,
  CLAIM,
  RETURN_HOME_NAME,
  FISH_ITEMS,
  profileFor,
  cropTiles,
  isMatureCarrot,
  isFishItem,
  msUntilNextDhakaTime,
  returnCommand
}
