'use strict'
// AFK bot — basic Minecraft AFK/digging bot for Tamim Bhai (Zipp_404) on
// HavenCraft, controlled from a private Discord server's #bot-panel.
//
// Built from the proven Madara_1ea lifecycle (AuthMe login, Render health
// server, spawn watchdog, reconnect ladder, Discord bridge, playerlist /
// status image cards) with everything else stripped out: NO PvP, NO
// anti-AFK (HavenCraft has no AFK kick).
//
// Behaviour:
//   - Stands AFK in game. Chunk view distance 2 (Render bandwidth).
//   - Discord #bot-panel is the single main channel, fully linked
//     in-game chat: ALL in-game lines relay there — player chat in
//     Madara style "<PlayerName> message" (rank/tags stripped),
//     broadcasts, bans, server/system lines, join/leave, and private
//     messages to the bot marked "[PM] <PlayerName> message". Plain
//     text typed in the panel goes to game chat exactly as typed, so
//     "/rtp" (or any slash command) runs as an in-game command. The
//     panel has NO user allowlist — the Discord server is private.
//   - Discord #general-chat receives ONLY the Tamim mention alert when
//     XP bottles finish / pickaxe repair fails at durability 15.
//     Nothing else is ever sent there.
//   - Special Discord commands: !dig (toggle digging), !drop all,
//     !p / playerlist and !s / status cards (status also shows the
//     bot's inventory; cards auto-delete after 1 minute), /logout
//     (or !logout) to leave the server and stay offline — hosting
//     and Discord stay online, no auto-reconnect, digging stops but
//     its on/off state is kept — and /login (or !login) to join
//     again (AuthMe login runs, AFK resumes, and digging resumes
//     only if it was ON before the logout). While logged out, any
//     other panel message just gets an offline reply.
//   - In-game /msg commands, ONLY from Zipp_404 and razzzi:
//     "dig" -> start ("digging start" reply), "digging stop" -> stop,
//     "drop all" -> drop everything ("All items dropped." reply).
//   - Digging: snap to the nearest cardinal facing, aim at the centre of
//     the block in front at eye level (second block), dig continuously
//     as it regenerates. Best pickaxe auto-equipped. If the inventory
//     fills, cobblestone/stone is dropped in the facing direction and
//     digging continues; tools and armor are never dropped that way.
//   - Pickaxe repair: the pickaxe must have MENDING. When its remaining
//     durability falls to 15, digging pauses and the bot throws XP
//     bottles (experience_bottle) at its feet in small batches,
//     re-equipping the pickaxe after each batch so Mending absorbs the
//     XP into it, until fully repaired — then digging resumes by itself.
//     If repair does not work (no Mending) or the XP bottles run out
//     with durability still low, digging stops and Tamim is mentioned in
//     #general-chat. The pickaxe is never allowed to break.
//
// Configuration: everything is hardcoded below EXCEPT three secrets /
// identity values, which come from environment variables (Render):
//   MC_USER       — Minecraft username the bot joins with
//   MC_LOGIN_CMD  — full AuthMe login command, e.g. "/login <password>"
//   DISCORD_TOKEN — Discord bot token
// plus PORT for the Render health server. No secrets in code, ever.

const mineflayer = require('mineflayer')
const http = require('http')
const {
  isAllowedMcName,
  parsePanelCommand,
  parseWhisperCommand,
  relayDecision,
  snapToCardinal,
  diggingTargetPos,
  pickaxeTier,
  remainingDurability
} = require('./lib/panel-commands')
const { formatRelayLine, formatPrivateMessage } = require('./lib/relay-format'); const { createMissionRunner } = require('./lib/tintin_mission-runner')

// ------------------------------------------------------------- config
const MC_HOST = 'mc.hvnbd.net'
const MC_PORT = 2566
const MC_VERSION = '1.20.1'
const VIEW_DISTANCE = 2
const PANEL_CHANNEL_ID = '1587404579287339183'
const GENERAL_CHANNEL_ID = '1587399992874770482' // Tamim alerts go here, not the busy panel
// In-game /msg commanders — the ONLY players the bot obeys by whisper.
const MSG_ALLOWLIST = ['Zipp_404', 'razzzi']
const CARD_MAX_PLAYERS = 50
// Pickaxe XP-bottle repair (pickaxe must have Mending).
const TAMIM_DISCORD_ID = '992369874909278250' // mentioned when repair fails / bottles finish
const REPAIR_TRIGGER_DURABILITY = 15 // pause and repair at this remaining durability
const REPAIR_BATCH_BOTTLES = 5 // bottles thrown per batch before re-checking durability
const XP_BOTTLE_NAME = 'experience_bottle'
// Repair pacing (tests shrink these via _setRepairTimingForTest).
const repairTiming = { throwDelayMs: 200, absorbWaitMs: 1500, recheckWaitMs: 1500 }

const env = {
  username: (process.env.MC_USER || '').trim(),
  loginCommand: (process.env.MC_LOGIN_CMD || '').trim(),
  discordToken: (process.env.DISCORD_TOKEN || '').trim()
}
const missingEnv = []
if (!env.username) missingEnv.push('MC_USER')
if (!env.loginCommand) missingEnv.push('MC_LOGIN_CMD')
if (!env.discordToken) missingEnv.push('DISCORD_TOKEN')

function log (msg) {
  console.log(`[${new Date().toISOString()}] ${msg}`)
}
function sleep (ms) { return new Promise((r) => setTimeout(r, ms)) }

if (missingEnv.length) {
  log(`CONFIG ERROR: missing environment variable(s): ${missingEnv.join(', ')}. ` +
    'Set them in the Render dashboard (Environment tab) and redeploy. ' +
    'The health server stays up so the problem is visible; the bot will not crash-loop.')
} else {
  log(`Config OK: joining ${MC_HOST}:${MC_PORT} as ${env.username}, panel channel ${PANEL_CHANNEL_ID}.`)
}
log(`/msg commanders: ${MSG_ALLOWLIST.join(', ')}`)

// Health server for Render Web Service hosting: Render gives the service a
// PORT and expects it to answer HTTP; UptimeRobot pings it to keep the free
// service awake. (Same pattern as Madara.)
if (process.env.PORT) {
  const healthPort = parseInt(process.env.PORT, 10)
  http
    .createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' })
      if (missingEnv.length) {
        res.end(`AFK bot is running but configuration is incomplete: missing ${missingEnv.join(', ')}.`)
      } else {
        res.end('AFK bot is running.')
      }
    })
    .listen(healthPort, () => log(`Health server listening on port ${healthPort}.`))
} else if (missingEnv.length) {
  // No PORT and incomplete config: stay alive quietly instead of exiting
  // into a crash-loop (Render always sets PORT, this is just a guard).
  setInterval(() => {}, 60 * 60 * 1000)
}

let failCount = 0
let bot = null
let loggedOut = false // true after panel /logout: stay offline, no auto-reconnect
let lastLogoutAt = 0
let spawnWatchdogTimer = null // forces a reconnect if a connection hangs before spawn
let reconnectScheduled = false // prevents double-scheduling when kick+end fire together
let lastLoginSent = 0

// Track messages the bot itself sends, so the relay doesn't echo them back.
let lastBotSay = { text: '', at: 0 }
function botSay (text) {
  lastBotSay = { text: String(text), at: Date.now() }
  bot.chat(text)
}

function sendLogin () {
  if (loggedOut || !bot) return
  if (!env.loginCommand) {
    log('Cannot login: MC_LOGIN_CMD secret is not set!')
    return
  }
  const now = Date.now()
  if (now - lastLoginSent < 10000) return // don't spam
  lastLoginSent = now
  try {
    botSay(env.loginCommand)
    log('Sent login command.')
  } catch (e) { log('Login chat failed: ' + e.message) }
}

function startBot () {
  if (loggedOut) {
    log('Minecraft connection not started: bot is logged out (panel /login joins again).')
    return
  }
  if (bot) {
    // Already connected/connecting (e.g. a reconnect timer firing
    // right after a panel /login) — never run two bots at once.
    log('Minecraft connection not started: a bot instance already exists.')
    return
  }
  if (!env.username || !env.loginCommand) {
    log('Minecraft connection not started: MC_USER and/or MC_LOGIN_CMD missing.')
    return
  }
  log(`Connecting as ${env.username} to ${MC_HOST}:${MC_PORT} (fails so far: ${failCount})`)
  bot = mineflayer.createBot({
    host: MC_HOST,
    port: MC_PORT,
    username: env.username,
    version: MC_VERSION,
    // Chunk view distance 2: the bot asks the server for only 2 chunks
    // around itself, which cuts chunk + entity traffic a lot — Render's
    // free bandwidth cap is 5 GB/month.
    viewDistance: VIEW_DISTANCE
  })

  // Spawn watchdog: a connection can hang silently — no spawn, no error, no
  // kick (seen 2026-11-10 on Render with Madara) — and the event-based
  // reconnect would never fire. If this bot has not spawned within 90s,
  // force a reconnect.
  const thisBot = bot
  if (spawnWatchdogTimer) clearTimeout(spawnWatchdogTimer)
  spawnWatchdogTimer = setTimeout(() => {
    if (bot === thisBot) {
      log('Spawn watchdog: not spawned after 90s, forcing a reconnect.')
      scheduleReconnect()
    }
  }, 90000)

  bot.on('spawn', () => {
    if (spawnWatchdogTimer) { clearTimeout(spawnWatchdogTimer); spawnWatchdogTimer = null }
    log(`Spawned. Server version: ${bot.version}`)
    // Join/leave event relay arms after the initial tab-list burst;
    // real joins in that window still relay via messagestr.
    joinLeaveRelayReadyAt = Date.now() + 10000
    failCount = 0
    lastLoginSent = 0
    setTimeout(sendLogin, 4000)
    // retry login a few times in case the auth plugin was slow
    setTimeout(sendLogin, 12000)
    setTimeout(sendLogin, 25000)
    // Digging state survives reconnects: if it was left ON, resume after
    // spawn + login. The login-success message resumes it early (see the
    // messagestr handler); this timer is the fallback in case that
    // message format is not recognised.
    if (diggingOn) {
      log('Digging was ON before disconnect — will resume after login.')
      setTimeout(() => {
        if (bot === thisBot) resumeDiggingIfWanted('spawn fallback timer')
      }, 20000)
    }
  })

  bot.on('chat', (username, message) => {
    if (username === bot.username) return
    // AuthMe-style prompt -> send login right away.
    if (/\/login|please login|log in/i.test(message)) {
      log('Server asked for login, sending command...')
      setTimeout(sendLogin, 1500)
    }
  })

  // Vanilla/Paper whisper event -> relay to panel as [PM] + /msg
  // control (allowlisted only). The same PM may also arrive via
  // messagestr; relayPrivateMessage dedupes it.
  bot.on('whisper', (username, message) => {
    relayPrivateMessage(username, message)
    handleWhisper(username, message, 'whisper-event')
  })

  // Join/leave -> panel. The server usually also prints a join/leave
  // line that messagestr relays; these events are the guarantee, and
  // relayJoinLeave dedupes against the messagestr line.
  bot.on('playerJoined', (player) => {
    if (player && player.username) relayJoinLeave(player.username, 'joined')
  })
  bot.on('playerLeft', (player) => {
    if (player && player.username) relayJoinLeave(player.username, 'left')
  })

  // Raw-message fallback: some servers use custom chat formats that
  // mineflayer's 'chat' event doesn't parse. This keeps the login-prompt
  // detection, the whisper control (Essentials-style /msg formats) and
  // the Discord relay working on those servers too. Private messages
  // relay to the panel marked [PM]; everything else relays as-is.
  bot.on('messagestr', (msgStr, _pos, _orig, sender) => {
    try {
      const s = (msgStr || '').trim()
      if (!s) return
      const senderName = nameForSender(sender)
      // skip the bot's own messages
      if (senderName === env.username) return
      // Whisper vs relay vs skip — see relayDecision. Server/system
      // lines in square brackets ("[Server] ...") relay to Discord,
      // and so do lines mentioning the bot's username; only the echo
      // of the bot's own say and the login command are dropped.
      const decision = relayDecision(s, {
        meName: env.username,
        allowlist: MSG_ALLOWLIST,
        loginCommand: env.loginCommand,
        lastBotSayText: lastBotSay.text,
        lastBotSayAt: lastBotSay.at
      })
      if (decision.action === 'skip') return
      if (decision.action === 'whisper') {
        relayPrivateMessage(senderName || decision.sender, decision.text)
        handleWhisper(senderName || decision.sender, decision.text, 'messagestr')
        return
      }
      // AuthMe rejected the login -> log it.
      if (/wrong password|incorrect password|not registered|login failed/i.test(s)) {
        log('AuthMe says the login failed (wrong password?). Check the MC_LOGIN_CMD secret.')
      }
      // login prompt fallback
      if (/\/login|please login|log in/i.test(s)) {
        log('Server asked for login (raw), sending command...')
        setTimeout(sendLogin, 1500)
      }
      // AuthMe login completed -> resume digging if it was left ON.
      if (/successfully logged|logged in successfully|you are now logged/i.test(s)) {
        resumeDiggingIfWanted('AuthMe login')
      }
      // relay -> Discord panel: player chat Madara style, system /
      // broadcast / ban / join-leave lines readable as-is.
      const out = formatRelayLine(s, senderName).text
      noteRelayedLine(out)
      sendToDiscord(sanitize(out))
    } catch (e) { /* ignore */ }
  })

  bot.on('kicked', (reason) => {
    if (loggedOut) { log('Kicked after panel /logout, staying offline.'); return }
    if (bot && bot !== thisBot) return // stale event from a replaced connection
    log('KICKED: ' + JSON.stringify(reason).slice(0, 300))
    scheduleReconnect()
  })

  bot.on('error', (err) => log('ERROR: ' + err.message))
  bot.on('end', () => {
    if (loggedOut) { log('Connection ended after panel /logout, staying offline.'); return }
    if (bot && bot !== thisBot) return // stale event from a replaced connection
    log('Connection ended.')
    scheduleReconnect()
  })
}

/* ---------- reconnect logic ---------- */
function scheduleReconnect () {
  if (loggedOut) {
    // Panel /logout: hosting and Discord stay online, the bot stays
    // out of the game. No auto-reconnect.
    if (spawnWatchdogTimer) { clearTimeout(spawnWatchdogTimer); spawnWatchdogTimer = null }
    bot = null
    return
  }
  if (reconnectScheduled) return // kick+end (or the watchdog) can race here
  if (!env.username || !env.loginCommand) return // nothing to reconnect
  reconnectScheduled = true
  handleDisconnect()
  try { if (bot) bot.quit() } catch (e) {}
  bot = null
  failCount++
  // Retry ladder (same as Madara): 5s, 10s, 30s, 1m, then every 5 minutes.
  const RETRY_LADDER_MS = [5000, 10000, 30000, 60000, 300000]
  const delay = RETRY_LADDER_MS[Math.min(failCount, RETRY_LADDER_MS.length) - 1]
  log(`Reconnecting in ${delay / 1000}s ... (consecutive fails: ${failCount})`)
  setTimeout(() => { reconnectScheduled = false; startBot() }, delay)
}

/* ---------- panel /logout + /login ---------- */
// /logout: quit the Minecraft server and stay offline. Hosting and
// Discord stay online; nothing auto-reconnects. Digging stops, but
// its on/off state is kept, so /login resumes digging only if it was
// ON before the logout. This frees the account so it can be used
// from a launcher; /login joins again.
function logoutBot () {
  if (loggedOut) {
    sendToDiscord('Bot is already logged out. Send /login to join again.')
    return
  }
  loggedOut = true
  lastLogoutAt = Date.now()
  reconnectScheduled = false
  if (spawnWatchdogTimer) { clearTimeout(spawnWatchdogTimer); spawnWatchdogTimer = null }
  // Stop the digging loop but KEEP the digging state (same as a
  // disconnect), so the next /login resumes it if it was ON.
  handleDisconnect()
  const old = bot
  bot = null
  try { if (old) old.stopDigging() } catch (e) { /* ignore */ }
  try { if (old) old.quit('Logged out from Discord panel') } catch (e) { /* already gone */ }
  log('Bot logged out. Send /login to join again.')
  sendToDiscord('Bot logged out. Send /login to join again.')
}

// /login: join the server again. Spawn handling sends the AuthMe
// login, AFK resumes, and digging resumes if it was ON before the
// logout (spawn/AuthMe-login resume paths); if digging was OFF it
// stays OFF.
function loginBot () {
  if (!loggedOut) {
    sendToDiscord(bot && bot.entity
      ? 'Bot is already logged in.'
      : 'Bot is already joining, give it a moment.')
    return
  }
  loggedOut = false
  failCount = 0
  reconnectScheduled = false
  log('Logging in again...')
  sendToDiscord('Logging in again...')
  // Give the old session a moment to clear so the server does not
  // see a duplicate login right after a /logout.
  const wait = Math.max(0, 2000 - (Date.now() - lastLogoutAt))
  if (wait > 0) setTimeout(startBot, wait)
  else startBot()
}

/* ---------- digging ---------- */
// Stone-farm digging: face a cardinal direction, dig the block in front at
// eye level (the second block) over and over as it regenerates.
// The digging on/off STATE lives outside the mineflayer connection, so it
// survives disconnects: if digging was ON and the bot drops (internet
// error, kick, server restart), it automatically resumes digging after
// rejoin + AuthMe login, with nobody sending the command again. Digging
// turns off only when explicitly toggled off. A full process restart
// resets it to OFF (expected).
let diggingOn = false
let diggingGeneration = 0 // bumped on every stop/start/disconnect so stale loops exit
let diggingLoopFor = null // the bot instance the current loop is running on

async function equipBestPickaxe () {
  if (!bot || !bot.inventory) return false
  const held = bot.heldItem
  const heldTier = held ? pickaxeTier(held.name) : 0
  let best = null
  let bestTier = heldTier
  for (const item of bot.inventory.items()) {
    const tier = pickaxeTier(item.name)
    if (tier > bestTier) { best = item; bestTier = tier }
  }
  if (!best) return heldTier > 0
  try {
    await bot.equip(best, 'hand')
    log(`Digging: equipped ${best.name}.`)
    return true
  } catch (e) {
    log('Digging: pickaxe equip failed: ' + e.message)
    return false
  }
}

// Toss stacks in the facing direction (slight upward look for throw
// distance) so the items land away from the bot and are not picked back
// up. Sequential with small delays so the server keeps up.
async function tossStacksFacing (items, yaw) {
  if (!bot || !bot.entity) return 0
  try { await bot.look(yaw, 0.35, true) } catch (e) { /* keep going */ }
  let tossed = 0
  for (const item of items) {
    if (!bot || !bot.entity) break
    try {
      await bot.tossStack(item)
      tossed++
    } catch (e) {
      log(`Drop failed (${item.name}): ${e.message}`)
    }
    await sleep(120)
  }
  return tossed
}

// Inventory full while digging: throw away cobblestone/stone only, keep
// digging. Pickaxes, tools and armor are never touched here.
async function dropStoneOverflow (yaw) {
  if (!bot || !bot.inventory) return
  let empty = 1
  try { empty = bot.inventory.emptySlotCount() } catch (e) { /* assume not full */ }
  if (empty > 0) return
  const stone = bot.inventory.items().filter(
    (it) => it.name === 'cobblestone' || it.name === 'stone'
  )
  if (!stone.length) {
    log('Digging: inventory full but no cobblestone/stone to drop.')
    return
  }
  const tossed = await tossStacksFacing(stone, yaw)
  log(`Digging: inventory was full, dropped ${tossed} cobblestone/stone stack(s).`)
}

// Mention Tamim in #general-chat (repair problems only) — the panel is
// busy with game chat relay, an alert there would scroll away unseen.
// Sent raw, deliberately NOT passed through sanitize(), the ping must
// work. Falls back to the panel if general-chat is unavailable.
function mentionTamim (text) {
  log('Discord mention to Tamim: ' + text)
  const target = discordGeneralChannel || discordChannel
  if (target) target.send(`<@${TAMIM_DISCORD_ID}> ${text}`).catch(() => {})
}

function heldPickaxe () {
  const held = bot && bot.heldItem
  return held && pickaxeTier(held.name) > 0 ? held : null
}

function findXpBottle () {
  if (!bot || !bot.inventory) return null
  return bot.inventory.items().find(
    (it) => it.name === XP_BOTTLE_NAME && it.count > 0
  ) || null
}

// XP-bottle pickaxe repair. Called between digs (top of every digging
// pass, so a resume after reconnect repairs before the first dig when
// durability is already low). Returns:
//   'ok'       — no repair needed, keep digging
//   'repaired' — fully repaired, keep digging
//   'resumed'  — bottles ran out but durability is back above the
//                trigger, keep digging (next low point will stop it)
//   'stop'     — digging has been turned OFF and Tamim mentioned
//   'aborted'  — toggled off / disconnected mid-repair; loop must exit
//                (digging state itself is untouched, so a reconnect
//                resume still works and will repair first)
async function repairPickaxeIfNeeded (generation, thisBot) {
  const pickaxe = heldPickaxe()
  if (!pickaxe) return 'ok'
  const start = remainingDurability(pickaxe)
  if (start === null || start > REPAIR_TRIGGER_DURABILITY) return 'ok'
  const max = pickaxe.maxDurability
  const aborted = () =>
    !diggingOn || generation !== diggingGeneration || bot !== thisBot || !bot.entity
  log(`Digging: pickaxe durability ${start}/${max} — pausing to repair with XP bottles.`)
  let bottlesThrown = 0
  let lastDurability = start
  let firstBatchChecked = false
  let noGainBatches = 0
  while (true) {
    if (aborted()) {
      log('Digging: pickaxe repair aborted (toggle-off or disconnect).')
      return 'aborted'
    }
    if (!findXpBottle()) {
      const d = remainingDurability(pickaxe)
      if (d !== null && d > REPAIR_TRIGGER_DURABILITY) {
        log(`Digging: XP bottles finished but pickaxe durability is ${d}/${max} — resuming digging.`)
        return 'resumed'
      }
      mentionTamim('⛏️ All XP bottles are finished. Pickaxe durability is now 15 and digging has stopped.')
      stopDigging('xp-bottles-finished')
      return 'stop'
    }
    // Throw one batch of bottles at the bot's feet. The bottle has to be
    // in hand to throw; the pickaxe goes straight back in hand after the
    // batch so Mending absorbs the XP orbs into the pickaxe.
    let thrownThisBatch = 0
    while (thrownThisBatch < REPAIR_BATCH_BOTTLES) {
      if (aborted()) {
        log('Digging: pickaxe repair aborted (toggle-off or disconnect).')
        return 'aborted'
      }
      const bottle = findXpBottle()
      if (!bottle) break
      if (!bot.heldItem || bot.heldItem.name !== XP_BOTTLE_NAME) {
        try { await bot.equip(bottle, 'hand') } catch (e) {
          log('Digging: XP bottle equip failed: ' + e.message)
          break
        }
      }
      // Look down at the feet so the orbs spawn on the bot.
      try { await bot.look(bot.entity.yaw, -1.45, true) } catch (e) { /* keep going */ }
      try {
        bot.activateItem()
      } catch (e) {
        log('Digging: XP bottle throw failed: ' + e.message)
        break
      }
      thrownThisBatch++
      bottlesThrown++
      await sleep(repairTiming.throwDelayMs)
    }
    if (!thrownThisBatch) {
      // Could not throw at all (equip/throw errors) — treat like a
      // failed repair rather than looping forever or breaking the pick.
      mentionTamim('⛏️ Pickaxe repair is not working — XP bottles could not be thrown. Digging has stopped so the pickaxe does not break.')
      stopDigging('pickaxe-repair-failed')
      return 'stop'
    }
    try { await bot.equip(pickaxe, 'hand') } catch (e) {
      log('Digging: pickaxe re-equip after XP bottles failed: ' + e.message)
    }
    await sleep(repairTiming.absorbWaitMs)
    if (aborted()) {
      log('Digging: pickaxe repair aborted (toggle-off or disconnect).')
      return 'aborted'
    }
    let d = remainingDurability(pickaxe)
    if (d === null) return 'ok' // durability data vanished; do not loop
    if (d <= lastDurability && d < max) {
      // Orbs may still be absorbing — wait once and re-check before
      // deciding the repair is not working.
      await sleep(repairTiming.recheckWaitMs)
      if (aborted()) {
        log('Digging: pickaxe repair aborted (toggle-off or disconnect).')
        return 'aborted'
      }
      d = remainingDurability(pickaxe)
      if (d === null) return 'ok'
    }
    const gained = d > lastDurability
    if (!firstBatchChecked) {
      firstBatchChecked = true
      if (!gained && bottlesThrown >= REPAIR_BATCH_BOTTLES) {
        // No durability back after the first batch: the pickaxe most
        // likely has no Mending. Stop wasting bottles, stop digging so
        // the pickaxe cannot break, and tell Tamim.
        mentionTamim('⛏️ Pickaxe repair is not working — durability did not increase after throwing XP bottles. The pickaxe may not have Mending. Digging has stopped so the pickaxe does not break.')
        stopDigging('pickaxe-repair-failed')
        return 'stop'
      }
    }
    if (d >= max) {
      log(`Digging: pickaxe fully repaired (${d}/${max}) using ${bottlesThrown} XP bottle(s). Resuming digging.`)
      return 'repaired'
    }
    if (gained) {
      noGainBatches = 0
    } else if (++noGainBatches >= 2 && findXpBottle()) {
      // Durability stopped rising below full (XP going elsewhere?) —
      // stop instead of wasting every bottle.
      mentionTamim('⛏️ Pickaxe repair is not working — durability stopped increasing before the pickaxe was full. Digging has stopped so the pickaxe does not break.')
      stopDigging('pickaxe-repair-failed')
      return 'stop'
    }
    lastDurability = d
    log(`Digging: repairing pickaxe — durability ${d}/${max} after ${bottlesThrown} XP bottle(s).`)
  }
}

async function diggingLoop (generation) {
  const thisBot = bot
  await equipBestPickaxe()
  while (diggingOn && generation === diggingGeneration && bot === thisBot && bot.entity) {
    try {
      // Pickaxe durability check between digs, before anything else this
      // pass: at 15 or below, pause and XP-bottle repair (see above).
      // The loop re-snaps facing and re-aims after repair, so resuming
      // needs nothing else here.
      await equipBestPickaxe()
      const repairResult = await repairPickaxeIfNeeded(generation, thisBot)
      if (repairResult === 'stop' || repairResult === 'aborted') break
      // Re-snap every pass: if something turned the bot (TP, knockback),
      // it straightens back to the nearest cardinal direction.
      const { yaw, step } = snapToCardinal(bot.entity.yaw)
      const target = diggingTargetPos(bot.entity.position, step)
      const feet = bot.entity.position.floored()
      const block = bot.blockAt(feet.offset(target.x - feet.x, target.y - feet.y, target.z - feet.z))
      if (!block || block.name === 'air' || block.name === 'cave_air' || block.name === 'void_air') {
        // Nothing there yet (stone has not regenerated) — wait, recheck.
        try { await bot.look(yaw, 0, true) } catch (e) { /* ignore */ }
        await sleep(300)
        continue
      }
      // Aim at the centre of the target block (level pitch, cardinal yaw).
      const centre = block.position.offset(0.5, 0.5, 0.5)
      try { await bot.lookAt(centre, true) } catch (e) { /* ignore */ }
      // Keep the best pickaxe in hand (covers a pickaxe breaking mid-farm).
      await equipBestPickaxe()
      if (bot.canDigBlock(block)) {
        await bot.dig(block)
      } else {
        await sleep(300)
      }
      if (diggingOn && generation === diggingGeneration) {
        await dropStoneOverflow(yaw)
      }
    } catch (e) {
      // Dig interrupted (block changed, disconnect, stop) — brief pause,
      // the loop condition decides whether to continue.
      await sleep(300)
    }
  }
  if (diggingLoopFor === thisBot) diggingLoopFor = null
  log('Digging loop ended.')
}

// Launch the digging loop on the current connection, if digging is wanted
// and a loop is not already running on this bot instance. The loop itself
// re-snaps the cardinal facing and re-equips the best pickaxe, so a resume
// after reconnect needs nothing else.
function launchDiggingLoop () {
  if (loggedOut || !diggingOn || !bot || !bot.entity) return false
  if (diggingLoopFor === bot) return true // already running on this connection
  diggingLoopFor = bot
  diggingGeneration++
  diggingLoop(diggingGeneration).catch((e) => log('Digging loop error: ' + e.message))
  return true
}

// Called after spawn + AuthMe login on a (re)join: if digging was left ON,
// resume it automatically.
function resumeDiggingIfWanted (reason) {
  if (loggedOut || !diggingOn) return false
  if (launchDiggingLoop()) {
    log(`Digging resumed automatically (${reason}).`)
    return true
  }
  return false
}

// Connection lost: kill the digging loop but KEEP the digging state, so
// the next join resumes it. Only an explicit toggle-off clears the state.
function handleDisconnect () {
  diggingGeneration++
  diggingLoopFor = null
  if (diggingOn) {
    log('Disconnected while digging was ON — digging state kept, will resume after rejoin + login.')
  }
}

function startDigging (source) {
  if (!bot || !bot.entity) return false
  const wasOn = diggingOn
  diggingOn = true
  if (!wasOn) log(`Digging started (${source}).`)
  launchDiggingLoop()
  return true // already digging is still a success for replies
}

function stopDigging (source) {
  if (!diggingOn) return false
  diggingOn = false
  diggingGeneration++
  diggingLoopFor = null
  try { if (bot) bot.stopDigging() } catch (e) { /* ignore */ }
  log(`Digging stopped (${source}).`)
  return true
}

// Drop the WHOLE inventory (armor and offhand included) in the facing
// direction. Returns how many stacks were tossed.
async function dropAll (source) {
  if (!bot || !bot.entity || !bot.inventory) return 0
  const { yaw } = snapToCardinal(bot.entity.yaw)
  // Slots 5-8 armor, 9-35 main, 36-44 hotbar, 45 offhand.
  const items = []
  for (let slot = 5; slot <= 45; slot++) {
    const item = bot.inventory.slots[slot]
    if (item) items.push(item)
  }
  const tossed = await tossStacksFacing(items, yaw)
  log(`Drop all (${source}): tossed ${tossed}/${items.length} stack(s).`)
  return tossed
}

/* ---------- whisper control (/msg) ---------- */
//   /msg <bot> dig         -> start digging, reply "digging start"
//   /msg <bot> digging stop  -> stop digging,  reply "digging stop"
//   /msg <bot> drop all     -> drop everything, reply "All items dropped."
// Only MSG_ALLOWLIST may do this; everyone else is silently ignored. The
// same whisper can arrive via the 'whisper' event AND the messagestr
// fallback on some servers — dedupe identical commands for a few seconds.
let lastWhisperCmd = { key: '', at: 0 }
function handleWhisper (username, message, via) {
  try {
    if (!username || username === env.username) return
    const cmd = parseWhisperCommand(message)
    if (!cmd) return // an ordinary whisper, not a command — stay silent
    if (!isAllowedMcName(username, MSG_ALLOWLIST)) {
      log(`Whisper command from NON-allowlisted ${username} ignored (${via}).`)
      return
    }
    const key = username.toLowerCase() + '|' + cmd.action
    const now = Date.now()
    if (lastWhisperCmd.key === key && now - lastWhisperCmd.at < 3000) return
    lastWhisperCmd = { key, at: now }
    if (!bot || !bot.entity) return
    const reply = (text) => { try { botSay(`/msg ${username} ${text}`) } catch (e) { /* ignore */ } }
    if (cmd.action === 'dig-start') {
      startDigging(`whisper:${username}`)
      reply('digging start')
    } else if (cmd.action === 'dig-stop') {
      stopDigging(`whisper:${username}`)
      reply('digging stop')
    } else if (cmd.action === 'drop-all') {
      dropAll(`whisper:${username}`)
        .then(() => reply('All items dropped.'))
        .catch((e) => log('Whisper drop all failed: ' + e.message))
    }
  } catch (e) { log('Whisper handler error: ' + e.message) }
}

/* ---------- Discord bridge (chat relay + #bot-panel) ---------- */
let discordClient = null
let discordChannel = null
let discordGeneralChannel = null

function sanitize (s) {
  return String(s).replace(/@/g, '@\u200b') // stop @everyone / @here pings
}
function sendToDiscord (text) {
  if (!discordChannel) return
  // Panel only, and relayed text can never ping anyone.
  discordChannel.send({
    content: String(text).slice(0, 1900),
    allowedMentions: { parse: [] }
  }).catch(() => {})
}

// Private message TO the bot -> panel, marked [PM]. The same PM can
// arrive via the 'whisper' event AND messagestr — relay it once.
let lastPmRelay = { key: '', at: 0 }
function relayPrivateMessage (username, message) {
  if (!username || username === env.username) return
  const key = String(username).toLowerCase() + '|' + String(message || '')
  const now = Date.now()
  if (lastPmRelay.key === key && now - lastPmRelay.at < 3000) return
  lastPmRelay = { key, at: now }
  sendToDiscord(sanitize(formatPrivateMessage(username, message)))
}

// Join/leave relay: remember lines messagestr already relayed so the
// playerJoined/playerLeft event does not double-post the same join.
let joinLeaveRelayReadyAt = 0
const recentRelayLines = [] // { text, at }
function noteRelayedLine (text) {
  const now = Date.now()
  recentRelayLines.push({ text: String(text).toLowerCase(), at: now })
  while (recentRelayLines.length && now - recentRelayLines[0].at > 10000) {
    recentRelayLines.shift()
  }
}
function relayJoinLeave (username, verb) {
  if (!username || username === env.username) return
  if (Date.now() < joinLeaveRelayReadyAt) return // initial tab-list burst
  // Give the server's own join/leave line a moment to relay first.
  setTimeout(() => {
    const name = String(username).toLowerCase()
    const already = recentRelayLines.some(
      (l) => l.text.includes(name) && l.text.includes(verb))
    if (!already) sendToDiscord(sanitize(`${username} ${verb} the game`))
  }, 800)
}

// Resolve a chat packet sender UUID -> player name via the tab list.
function nameForSender (sender) {
  if (!sender || !bot || !bot.players) return null
  const su = String(sender).toLowerCase().replace(/-/g, '')
  if (!su) return null
  for (const name of Object.keys(bot.players)) {
    const p = bot.players[name]
    const pu = String((p && p.uuid) || '').toLowerCase().replace(/-/g, '')
    if (pu && pu === su) return name
  }
  return null
}

/* ---------- panel info cards (Madara design) ---------- */
// Designed Playerlist + Status cards: rendered as PNG images in the
// HavenCraft purple style. Heads come from mc-heads (Java skins;
// Bedrock/unknown players get its default Steve face). Any failure
// anywhere falls back to the text versions. Both cards auto-delete after
// 1 minute — a reply to a deleted card gets a mention notice (see the
// panel handler). The Status card shows the bot's own position, standing
// block, HEALTH + HUNGER, nearby players/entities, and — only on this
// bot — its INVENTORY contents.
const CARD_DELETE_MS = 60 * 1000 // cards disappear 1 minute after posting
const headCache = new Map()
const deletedCardIds = new Map() // card message id -> deletion time (for reply notices)
let sharpModule // undefined = not tried yet, null = unavailable

function setupCardFonts () {
  try {
    const fs = require('fs')
    const os = require('os')
    const path = require('path')
    const dir = path.join(__dirname, 'fonts')
    // Fonts ship embedded (lib/fonts-data.js) so the repo stays text-only;
    // write them out once, then point fontconfig at the folder.
    const embedded = require('./lib/fonts-data')
    fs.mkdirSync(dir, { recursive: true })
    for (const [name, b64] of Object.entries(embedded)) {
      const file = path.join(dir, name)
      if (!fs.existsSync(file)) fs.writeFileSync(file, Buffer.from(b64, 'base64'))
    }
    const conf = path.join(os.tmpdir(), 'afk-bot-fonts.conf')
    fs.writeFileSync(
      conf,
      `<?xml version="1.0"?><fontconfig><dir>${dir}</dir><cachedir>${os.tmpdir()}</cachedir></fontconfig>`
    )
    process.env.FONTCONFIG_FILE = conf
  } catch (_) {
    /* system fonts are fine too */
  }
}

function loadSharp () {
  if (sharpModule !== undefined) return sharpModule
  try {
    setupCardFonts()
    sharpModule = require('sharp')
  } catch (_) {
    sharpModule = null
  }
  return sharpModule
}

async function fetchHeadBase64 (name) {
  if (headCache.has(name)) return headCache.get(name)
  // Try several head services in order so the card shows the player's
  // Minecraft face; the letter tile is only the last resort. Bedrock
  // names carry a dot prefix (.Rafi_PRX) — also try without the dot.
  const variants = name.startsWith('.') ? [name, name.slice(1)] : [name]
  const sources = [
    (n) => 'https://mc-heads.net/avatar/' + encodeURIComponent(n) + '/100',
    (n) => 'https://crafthead.net/avatar/' + encodeURIComponent(n) + '/100',
    (n) => 'https://minotar.net/helm/' + encodeURIComponent(n) + '/100.png'
  ]
  let out = null
  outer:
  for (const variant of variants) {
    for (const source of sources) {
      try {
        const ctrl = new AbortController()
        const t = setTimeout(() => ctrl.abort(), 2500)
        const res = await fetch(source(variant), { signal: ctrl.signal })
        clearTimeout(t)
        if (res.ok) {
          const buf = Buffer.from(await res.arrayBuffer())
          if (buf.length > 100) {
            out = buf.toString('base64')
            break outer
          }
        }
      } catch (_) {
        /* try the next source */
      }
    }
  }
  headCache.set(name, out)
  return out
}

function cardPingColor (ping) {
  if (ping === null) return '#9ca3af'
  if (ping < 50) return '#4ade80'
  if (ping < 120) return '#fbbf24'
  return '#f87171'
}

function xmlEsc (s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

// Delete a card message 1 minute after it was posted, and remember its id
// so a later reply to it can be answered with the auto-delete notice.
function scheduleCardDelete (sentMsg) {
  if (!sentMsg || !sentMsg.id) return
  setTimeout(() => {
    sentMsg.delete().then(() => {
      deletedCardIds.set(sentMsg.id, Date.now())
      const cutoff = Date.now() - 60 * 60 * 1000
      for (const [id, at] of deletedCardIds) if (at < cutoff) deletedCardIds.delete(id)
    }).catch(() => {})
  }, CARD_DELETE_MS)
}

async function buildPlayerlistCard (players) {
  const sharp = loadSharp()
  if (!sharp) return null
  const W = 1280
  const PAD = 36
  const GAP = 16
  const CELL_W = (W - PAD * 2 - GAP) / 2
  const CELL_H = 78
  const GRID_Y = 100
  const rows = Math.max(1, Math.ceil(players.length / 2))
  const H = GRID_Y + rows * CELL_H + (rows - 1) * GAP + 30
  const heads = await Promise.all(players.map((p) => fetchHeadBase64(p.name)))
  const tileColors = ['#4c1d95', '#6d28d9', '#7c3aed', '#831843', '#581c87', '#701a75', '#5b21b6', '#9333ea']

  let cells = ''
  players.forEach((p, i) => {
    const x = PAD + (i % 2) * (CELL_W + GAP)
    const y = GRID_Y + Math.floor(i / 2) * (CELL_H + GAP)
    const pc = cardPingColor(p.ping)
    const pingText = p.ping === null ? '? ping' : `${p.ping} ping`
    const head = heads[i]
      ? `<clipPath id="hc${i}"><rect x="${x + 13}" y="${y + 13}" width="52" height="52" rx="10"/></clipPath><image x="${x + 13}" y="${y + 13}" width="52" height="52" clip-path="url(#hc${i})" href="data:image/png;base64,${heads[i]}"/>`
      : `<rect x="${x + 13}" y="${y + 13}" width="52" height="52" rx="10" fill="${tileColors[i % tileColors.length]}"/><text x="${x + 39}" y="${y + 51}" font-family="Poppins" font-weight="700" font-size="26" fill="#ffffff" text-anchor="middle">${xmlEsc(p.name[0].toUpperCase())}</text>`
    cells += `
    <g>
      <rect x="${x}" y="${y}" width="${CELL_W}" height="${CELL_H}" rx="16" fill="#12121f" stroke="#26263f"/>
      ${head}
      <text x="${x + 82}" y="${y + 50}" font-family="Poppins" font-weight="600" font-size="25" fill="#f4f4fa">${xmlEsc(p.name)}</text>
      <text x="${x + CELL_W - 24}" y="${y + 50}" font-family="Poppins" font-weight="600" font-size="23" fill="${pc}" text-anchor="end">${pingText}</text>
    </g>`
  })

  const badgeText = `${players.length} / ${CARD_MAX_PLAYERS}`
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <rect x="2" y="2" width="${W - 4}" height="${H - 4}" rx="26" fill="#0a0a15" stroke="#3b2d5c" stroke-width="2"/>
  <text x="${PAD}" y="60" font-family="Poppins" font-weight="700" font-size="40" fill="#ffffff">Online Players</text>
  <rect x="${W - PAD - 132}" y="24" width="132" height="46" rx="23" fill="none" stroke="#22c55e" stroke-width="2"/>
  <text x="${W - PAD - 66}" y="57" font-family="Poppins" font-weight="600" font-size="24" fill="#4ade80" text-anchor="middle">${badgeText}</text>
  ${cells}
</svg>`
  return sharp(Buffer.from(svg)).png().toBuffer()
}

// One chip-grid section (Nearby Entities / Inventory) for the status card.
// pairs = [[name, count], ...]. Returns { svg, height } where height is
// the vertical space the section occupies starting at y.
function statusChipSection (title, pairs, emptyText, y, W, PAD) {
  const COLS = 3
  const GAP = 14
  const CHIP_W = (W - PAD * 2 - (COLS - 1) * GAP) / COLS
  const CHIP_H = 58
  const MAX_CHIPS = 18
  const shown = pairs.slice(0, MAX_CHIPS)
  const extra = pairs.length - shown.length
  let svg = `
  <rect x="${PAD}" y="${y}" width="7" height="26" rx="3" fill="#a855f7"/>
  <text x="${PAD + 18}" y="${y + 22}" font-family="Poppins" font-weight="700" font-size="23" fill="#ffffff">${xmlEsc(title)}</text>`
  if (!pairs.length) {
    svg += `
  <text x="${W - PAD}" y="${y + 22}" font-family="Poppins" font-weight="500" font-size="18" fill="#8f8fb0" text-anchor="end">${xmlEsc(emptyText)}</text>`
    return { svg, height: 34 }
  }
  const note = extra > 0 ? `${pairs.length} types (+${extra} more)` : `${pairs.length} types`
  svg += `
  <text x="${W - PAD}" y="${y + 22}" font-family="Poppins" font-weight="500" font-size="18" fill="#8f8fb0" text-anchor="end">${note}</text>`
  const gridY = y + 34
  shown.forEach(([name, count], i) => {
    const cx = PAD + (i % COLS) * (CHIP_W + GAP)
    const cy = gridY + Math.floor(i / COLS) * (CHIP_H + GAP)
    const countText = `${count}x`
    const pillW = Math.max(56, countText.length * 13 + 26)
    const label = name.length > 24 ? name.slice(0, 23) + '…' : name
    svg += `
      <g>
        <rect x="${cx}" y="${cy}" width="${CHIP_W}" height="${CHIP_H}" rx="14" fill="#12121f" stroke="#26263f"/>
        <text x="${cx + 18}" y="${cy + 37}" font-family="Poppins" font-weight="500" font-size="20" fill="#f4f4fa">${xmlEsc(label)}</text>
        <rect x="${cx + CHIP_W - 18 - pillW}" y="${cy + 14}" width="${pillW}" height="30" rx="15" fill="#3b1470"/>
        <text x="${cx + CHIP_W - 18 - pillW / 2}" y="${cy + 36}" font-family="Poppins" font-weight="700" font-size="17" fill="#d8b4fe" text-anchor="middle">${countText}</text>
      </g>`
  })
  const rows = Math.ceil(shown.length / COLS)
  return { svg, height: 34 + rows * CHIP_H + (rows - 1) * GAP }
}

// Status card: same style as the Playerlist card. HEALTH + HUNGER are the
// BOT's own values. INVENTORY section is this bot's addition.
async function buildStatusCard ({ position, block, health, food, nearbyPlayers, entities, inventory }) {
  const sharp = loadSharp()
  if (!sharp) return null
  const W = 1280
  const PAD = 36
  const panelW = (W - PAD * 2 - 16) / 2
  const playersJoined = nearbyPlayers.length ? nearbyPlayers.join(', ') : 'None nearby'
  const playersText = playersJoined.length > 90 ? playersJoined.slice(0, 90) + '…' : playersJoined
  const healthText = health === null || health === undefined ? '—' : `${health} / 20`
  const foodText = food === null || food === undefined ? '—' : `${food} / 20`

  const entitiesSection = statusChipSection('Nearby Entities', entities, 'None nearby', 378, W, PAD)
  const inventoryY = 378 + entitiesSection.height + 26
  const inventorySection = statusChipSection('Inventory', inventory || [], 'Empty', inventoryY, W, PAD)
  const H = inventoryY + inventorySection.height + 32

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <rect x="2" y="2" width="${W - 4}" height="${H - 4}" rx="26" fill="#0a0a15" stroke="#3b2d5c" stroke-width="2"/>
  <text x="${PAD}" y="60" font-family="Poppins" font-weight="700" font-size="40" fill="#ffffff">Status</text>
  <rect x="${W - PAD - 168}" y="24" width="168" height="46" rx="23" fill="none" stroke="#22c55e" stroke-width="2"/>
  <circle cx="${W - PAD - 140}" cy="47" r="6" fill="#4ade80"/>
  <text x="${W - PAD - 124}" y="56" font-family="Poppins" font-weight="600" font-size="21" fill="#4ade80">In Game</text>
  <rect x="${PAD}" y="92" width="${panelW}" height="98" rx="16" fill="#12121f" stroke="#26263f"/>
  <text x="${PAD + 22}" y="126" font-family="Poppins" font-weight="600" font-size="16" fill="#a78bfa" letter-spacing="3">POSITION</text>
  <text x="${PAD + 22}" y="168" font-family="Poppins" font-weight="600" font-size="31" fill="#f4f4fa">${xmlEsc(position)}</text>
  <rect x="${PAD + panelW + 16}" y="92" width="${panelW}" height="98" rx="16" fill="#12121f" stroke="#26263f"/>
  <text x="${PAD + panelW + 38}" y="126" font-family="Poppins" font-weight="600" font-size="16" fill="#a78bfa" letter-spacing="3">STANDING ON</text>
  <text x="${PAD + panelW + 38}" y="168" font-family="Poppins" font-weight="600" font-size="31" fill="#f4f4fa">${xmlEsc(block)}</text>
  <rect x="${PAD}" y="206" width="${panelW}" height="66" rx="16" fill="#12121f" stroke="#26263f"/>
  <text x="${PAD + 22}" y="232" font-family="Poppins" font-weight="600" font-size="15" fill="#f87171" letter-spacing="3">HEALTH</text>
  <text x="${PAD + 22}" y="262" font-family="Poppins" font-weight="600" font-size="25" fill="#f4f4fa">${xmlEsc(healthText)}</text>
  <rect x="${PAD + panelW + 16}" y="206" width="${panelW}" height="66" rx="16" fill="#12121f" stroke="#26263f"/>
  <text x="${PAD + panelW + 38}" y="232" font-family="Poppins" font-weight="600" font-size="15" fill="#fbbf24" letter-spacing="3">HUNGER</text>
  <text x="${PAD + panelW + 38}" y="262" font-family="Poppins" font-weight="600" font-size="25" fill="#f4f4fa">${xmlEsc(foodText)}</text>
  <rect x="${PAD}" y="288" width="${W - PAD * 2}" height="66" rx="16" fill="#12121f" stroke="#26263f"/>
  <text x="${PAD + 22}" y="329" font-family="Poppins" font-weight="600" font-size="16" fill="#a78bfa" letter-spacing="3">NEARBY PLAYERS</text>
  <text x="${PAD + 268}" y="330" font-family="Poppins" font-weight="500" font-size="22" fill="${nearbyPlayers.length ? '#f4f4fa' : '#8f8fb0'}">${xmlEsc(playersText)}</text>
  ${entitiesSection.svg}
  ${inventorySection.svg}
</svg>`
  return sharp(Buffer.from(svg)).png().toBuffer()
}

async function replyPlayerList (msg) {
  if (!bot || !bot.entity) {
    await msg.reply('MC bot is not connected right now, try again in a bit.').catch(() => {})
    return
  }
  // Every player in the tab list, no exclusions — including the bot itself.
  // A-Z order, case-insensitive.
  const names = Object.keys(bot.players || {}).sort((a, b) =>
    a.toLowerCase().localeCompare(b.toLowerCase())
  )
  const players = names.map((n) => {
    const p = bot.players[n]
    return { name: n, ping: p && typeof p.ping === 'number' ? p.ping : null }
  })
  // Designed image card first; the plain text list stays as the fallback.
  // Both forms auto-delete after 1 minute.
  try {
    const card = await buildPlayerlistCard(players)
    if (card) {
      const sent = await msg.reply({ files: [{ attachment: card, name: 'playerlist.png' }] })
      scheduleCardDelete(sent)
      log(`Discord playerlist card -> ${players.length} players.`)
      return
    }
  } catch (e) {
    log('Playerlist card failed, using text: ' + e.message)
  }
  const entries = players.map((p) => (p.ping === null ? `${p.name}-?ping` : `${p.name}-${p.ping}ping`))
  const text = entries.length
    ? `Online Players: ${entries.join(', ')}`
    : 'Online Players: N/A'
  const sentText = await msg.reply(text.slice(0, 1900)).catch(() => null)
  scheduleCardDelete(sentText)
  log(`Discord playerlist -> ${entries.length} players.`)
}

// 'iron_golem' -> 'Iron Golem', 'cobblestone' -> 'Cobblestone'.
function humanizeName (name) {
  return String(name || 'Unknown').replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
}

// Aggregated inventory contents as [displayName, totalCount] pairs,
// biggest stacks first. Armor and offhand included.
function inventoryPairs () {
  const counts = {}
  if (bot && bot.inventory) {
    for (let slot = 5; slot <= 45; slot++) {
      const item = bot.inventory.slots[slot]
      if (!item) continue
      const key = humanizeName(item.name)
      counts[key] = (counts[key] || 0) + item.count
    }
  }
  return Object.keys(counts)
    .map((k) => [k, counts[k]])
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
}

async function replyStatus (msg) {
  if (!bot || !bot.entity) {
    await msg.reply('MC bot is not connected right now, try again in a bit.').catch(() => {})
    return
  }
  // The status is the BOT's own: its position, health, hunger, inventory
  // and surroundings.
  const pos = bot.entity.position
  const x = Math.floor(pos.x); const y = Math.floor(pos.y); const z = Math.floor(pos.z)
  let blockName = 'Unknown'
  try {
    const b = bot.blockAt(pos.offset(0, -1, 0))
    if (b) blockName = b.displayName || b.name || 'Unknown'
  } catch (e) { /* keep Unknown */ }
  const health = typeof bot.health === 'number' ? Math.round(bot.health) : null
  const food = typeof bot.food === 'number' ? Math.round(bot.food) : null
  // 3D scan: 20 blocks in all directions, including above and below.
  const RADIUS = 20
  const nearbyPlayers = []
  const entityCounts = {}
  for (const e of Object.values(bot.entities || {})) {
    if (!e || !e.position) continue
    let d
    try { d = e.position.distanceTo(pos) } catch (err) { continue }
    if (d > RADIUS) continue
    if (e.type === 'player') {
      const un = e.username
      if (un && un !== bot.username) nearbyPlayers.push(un)
    } else {
      if (bot.entity && e.id === bot.entity.id) continue
      const key = humanizeName(e.name || 'Unknown')
      entityCounts[key] = (entityCounts[key] || 0) + 1
    }
  }
  nearbyPlayers.sort()
  const entityPairs = Object.keys(entityCounts).sort().map((k) => [k, entityCounts[k]])
  const invPairs = inventoryPairs()
  // Designed image card first; the plain text status stays as the fallback.
  // Both forms auto-delete after 1 minute.
  try {
    const card = await buildStatusCard({
      position: `${x} · ${y} · ${z}`,
      block: blockName,
      health,
      food,
      nearbyPlayers,
      entities: entityPairs,
      inventory: invPairs
    })
    if (card) {
      const sent = await msg.reply({ files: [{ attachment: card, name: 'status.png' }] })
      scheduleCardDelete(sent)
      log(`Discord status card -> bot at ${x} ${y} ${z}, HP ${health}, food ${food}, digging ${diggingOn ? 'ON' : 'OFF'}, ${invPairs.length} inventory types.`)
      return
    }
  } catch (e) {
    log('Status card failed, using text: ' + e.message)
  }
  const entityList = entityPairs.map(([k, c]) => `${k} - ${c}x`)
  const invList = invPairs.map(([k, c]) => `${k} - ${c}x`)
  const lines = []
  lines.push(
    `Position: ${x} ${y} ${z}`,
    `Block: ${blockName}`,
    `Health: ${health === null ? 'N/A' : health + '/20'}`,
    `Hunger: ${food === null ? 'N/A' : food + '/20'}`,
    `Digging: ${diggingOn ? 'ON' : 'OFF'}`,
    `Nearby Players: ${nearbyPlayers.length ? nearbyPlayers.join(', ') : 'N/A'}`,
    `Nearby Entities: ${entityList.length ? entityList.join(', ') : 'N/A'}`,
    `Inventory: ${invList.length ? invList.join(', ') : 'Empty'}`
  )
  const sentText = await msg.reply(lines.join('\n').slice(0, 1900)).catch(() => null)
  scheduleCardDelete(sentText)
  log(`Discord status -> bot at ${x} ${y} ${z}, ${invPairs.length} inventory types.`)
}

async function startDiscord () {
  if (!env.discordToken) {
    log('Discord bridge not started: DISCORD_TOKEN missing.')
    return
  }
  let Discord
  try {
    Discord = require('discord.js')
  } catch (e) {
    log('discord.js not installed, Discord bridge disabled.')
    return
  }
  discordClient = new Discord.Client({
    intents: [
      Discord.GatewayIntentBits.Guilds,
      Discord.GatewayIntentBits.GuildMessages,
      Discord.GatewayIntentBits.MessageContent
    ]
  })

  discordClient.on('ready', async () => {
    log(`Discord logged in as ${discordClient.user.tag}`)
    try {
      discordChannel = await discordClient.channels.fetch(PANEL_CHANNEL_ID)
      discordGeneralChannel = await discordClient.channels.fetch(GENERAL_CHANNEL_ID).catch(() => null)
      log('Discord bridge channel ready.')
      sendToDiscord('🟢 AFK bot bridge online.')
    } catch (e) {
      log('Discord channel fetch failed: ' + e.message)
    }
  })

  discordClient.on('messageCreate', async (msg) => {
    try {
      if (!msg || !msg.author || msg.author.bot) return
      if (msg.channelId !== PANEL_CHANNEL_ID) return
      // Reply to an auto-deleted card: tell the sender (with a mention)
      // that the card is gone, then keep processing their message.
      if (msg.reference && msg.reference.messageId && deletedCardIds.has(msg.reference.messageId)) {
        await msg.reply(`<@${msg.author.id}> That card was auto-deleted after 1 minute — send the command again for a fresh one.`).catch(() => {})
      }
      // NO user allowlist: the Discord server is private, anyone in the
      // panel may control the bot.
      const parsed = parsePanelCommand(msg.content)
      if (parsed.type === 'ignore') return
      if (parsed.type === 'login') {
        loginBot()
        return
      }
      if (loggedOut) {
        await msg.reply('Bot is offline. Send /login to join again.').catch(() => {})
        return
      }
      if (parsed.type === 'logout') {
        logoutBot()
        return
      }
      if (parsed.type === 'playerlist') {
        await replyPlayerList(msg)
        return
      }
      if (parsed.type === 'status') {
        await replyStatus(msg)
        return
      }
      if (parsed.type === 'dig-toggle') {
        if (!bot || !bot.entity) {
          await msg.reply('MC bot is not connected right now, try again in a bit.').catch(() => {})
          return
        }
        if (diggingOn) {
          stopDigging(`discord:${msg.author.username || msg.author.id}`)
          await msg.reply('⛏️ Digging stopped.').catch(() => {})
        } else {
          startDigging(`discord:${msg.author.username || msg.author.id}`)
          await msg.reply('⛏️ Digging started.').catch(() => {})
        }
        return
      }
      if (parsed.type === 'drop-all') {
        if (!bot || !bot.entity) {
          await msg.reply('MC bot is not connected right now, try again in a bit.').catch(() => {})
          return
        }
        await dropAll(`discord:${msg.author.username || msg.author.id}`)
        await msg.reply('All items dropped.').catch(() => {})
        return
      }
      if (parsed.type === 'unknown-command') {
        await msg.reply('Commands: !dig (toggle digging) | !drop all | !p / playerlist | !s / status | /logout (leave server, stay offline) | /login (join again) — anything else typed here goes straight to in-game chat (slash commands like /rtp run in game).').catch(() => {})
        return
      }
      // Plain message -> game chat exactly as typed (bridge). A leading
      // "/" therefore runs as an in-game command.
      if (parsed.type === 'relay') {
        if (!bot || !bot.entity) {
          await msg.reply('MC bot is not connected right now, try again in a bit.').catch(() => {})
          return
        }
        botSay(parsed.text)
        log(`Discord -> MC: ${parsed.text.slice(0, 80)}`)
        await msg.react('✅').catch(() => {})
      }
    } catch (e) {
      log('Discord message handler error: ' + e.message)
    }
  })

  discordClient.on('error', (e) => log('Discord ERROR: ' + (e && e.message)))
  try {
    await discordClient.login(env.discordToken)
  } catch (e) {
    log('Discord login failed: ' + e.message)
    discordClient = null
  }
}

process.on('uncaughtException', (err) => {
  log('UNCAUGHT: ' + err.message)
  scheduleReconnect()
})

// Graceful shutdown: just quit cleanly.
let sigtermHandled = false
process.on('SIGTERM', () => {
  if (sigtermHandled) return
  sigtermHandled = true
  log('SIGTERM received: shutting down.')
  try { if (bot) bot.quit('Shutting down') } catch (e) {}
  try { if (discordClient) discordClient.destroy() } catch (e) {}
  process.exit(0)
})

if (require.main === module) {
  startDiscord()
  startBot(); const missions = createMissionRunner({ getBot: () => bot, isLoggedOut: () => loggedOut, username: 'Tintin', log, notify: (msg) => sendToDiscord(msg) }); missions.start()
}

// Test hooks (used by test/ and scripts/; harmless in production).
module.exports = {
  startBot,
  startDiscord,
  buildPlayerlistCard,
  buildStatusCard,
  startDigging,
  stopDigging,
  resumeDiggingIfWanted,
  isDiggingOn: () => diggingOn,
  isLoggedOut: () => loggedOut,
  logoutBot,
  loginBot,
  getBot: () => bot,
  // test-only hooks (test/digging-resume.test.js, test/pickaxe-repair.test.js)
  _setBotForTest: (fake) => { bot = fake },
  _handleDisconnectForTest: handleDisconnect,
  _diggingLoopFor: () => diggingLoopFor,
  _setDiscordChannelForTest: (fake) => { discordChannel = fake; discordGeneralChannel = fake },
  _setRepairTimingForTest: (t) => { Object.assign(repairTiming, t) }
}
