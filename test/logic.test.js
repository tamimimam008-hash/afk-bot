'use strict'
// Logic tests for the AFK bot's pure helpers (lib/panel-commands.js).
// Run: node test/logic.test.js   (no dependencies needed)
const assert = require('assert')
const {
  isAllowedMcName,
  parsePanelCommand,
  parseWhisperCommand,
  parsePrivateMessage,
  relayDecision,
  snapToCardinal,
  diggingTargetPos,
  pickaxeTier
} = require('../lib/panel-commands')
const {
  formatRelayLine,
  formatPrivateMessage,
  sanitizeMentions
} = require('../lib/relay-format')

let passed = 0
function check (name, fn) {
  fn()
  passed++
  console.log(`ok ${passed} - ${name}`)
}

// ---- Discord panel parsing
check('!dig toggles digging', () => {
  assert.deepStrictEqual(parsePanelCommand('!dig'), { type: 'dig-toggle' })
  assert.deepStrictEqual(parsePanelCommand('  !DIG  '), { type: 'dig-toggle' })
})
check('!drop all drops everything', () => {
  assert.deepStrictEqual(parsePanelCommand('!drop all'), { type: 'drop-all' })
  assert.deepStrictEqual(parsePanelCommand('!Drop   All'), { type: 'drop-all' })
})
check('playerlist / !p and status / !s cards', () => {
  assert.deepStrictEqual(parsePanelCommand('playerlist'), { type: 'playerlist' })
  assert.deepStrictEqual(parsePanelCommand('!p'), { type: 'playerlist' })
  assert.deepStrictEqual(parsePanelCommand('status'), { type: 'status' })
  assert.deepStrictEqual(parsePanelCommand('!s'), { type: 'status' })
})
check('/login and /logout panel commands, exact match only', () => {
  assert.deepStrictEqual(parsePanelCommand('/login'), { type: 'login' })
  assert.deepStrictEqual(parsePanelCommand('!login'), { type: 'login' })
  assert.deepStrictEqual(parsePanelCommand('  /LOGIN  '), { type: 'login' })
  assert.deepStrictEqual(parsePanelCommand('/logout'), { type: 'logout' })
  assert.deepStrictEqual(parsePanelCommand('!logout'), { type: 'logout' })
  assert.deepStrictEqual(parsePanelCommand('  !LOGOUT  '), { type: 'logout' })
  // "/login <password>" is an AuthMe command for the game, not panel login.
  assert.deepStrictEqual(parsePanelCommand('/login secret'), { type: 'relay', text: '/login secret' })
  assert.deepStrictEqual(parsePanelCommand('/logout now'), { type: 'relay', text: '/logout now' })
})
check('plain text relays exactly as typed, slash commands included', () => {
  assert.deepStrictEqual(parsePanelCommand('hello everyone'), { type: 'relay', text: 'hello everyone' })
  assert.deepStrictEqual(parsePanelCommand('/rtp'), { type: 'relay', text: '/rtp' })
  assert.deepStrictEqual(parsePanelCommand('/msg Zipp_404 hi there'), { type: 'relay', text: '/msg Zipp_404 hi there' })
  assert.deepStrictEqual(parsePanelCommand('/home base'), { type: 'relay', text: '/home base' })
})
check('unknown ! command and empty message', () => {
  assert.deepStrictEqual(parsePanelCommand('!pvp fight x'), { type: 'unknown-command' })
  assert.deepStrictEqual(parsePanelCommand('!xyz'), { type: 'unknown-command' })
  assert.deepStrictEqual(parsePanelCommand(''), { type: 'ignore' })
  assert.deepStrictEqual(parsePanelCommand('   '), { type: 'ignore' })
})

// ---- in-game /msg parsing
check('/msg dig starts, digging stop stops, drop all drops', () => {
  assert.deepStrictEqual(parseWhisperCommand('dig'), { action: 'dig-start' })
  assert.deepStrictEqual(parseWhisperCommand('Dig'), { action: 'dig-start' })
  assert.deepStrictEqual(parseWhisperCommand('digging stop'), { action: 'dig-stop' })
  assert.deepStrictEqual(parseWhisperCommand('  digging   stop '), { action: 'dig-stop' })
  assert.deepStrictEqual(parseWhisperCommand('drop all'), { action: 'drop-all' })
})
check('/msg "dig off" is NOT a command (stop is "digging stop")', () => {
  assert.strictEqual(parseWhisperCommand('dig off'), null)
  assert.strictEqual(parseWhisperCommand('hello'), null)
  assert.strictEqual(parseWhisperCommand(''), null)
})

// ---- /msg allowlist
check('allowlist accepts Zipp_404 and razzzi only', () => {
  const allow = ['Zipp_404', 'razzzi']
  assert.strictEqual(isAllowedMcName('Zipp_404', allow), true)
  assert.strictEqual(isAllowedMcName('zipp_404', allow), true)
  assert.strictEqual(isAllowedMcName('razzzi', allow), true)
  assert.strictEqual(isAllowedMcName('RAZZZI', allow), true)
  assert.strictEqual(isAllowedMcName('alxxq', allow), false)
  assert.strictEqual(isAllowedMcName('Madara_1ea', allow), false)
  assert.strictEqual(isAllowedMcName('', allow), false)
  assert.strictEqual(isAllowedMcName(null, allow), false)
})

// ---- private message extraction (formats from the Madara build)
check('Essentials bracket /msg format', () => {
  const opts = { meName: 'Tintin', allowlist: ['Zipp_404', 'razzzi'] }
  assert.deepStrictEqual(
    parsePrivateMessage('[Zipp_404 -> me] dig', opts),
    { sender: 'Zipp_404', text: 'dig' }
  )
  assert.deepStrictEqual(
    parsePrivateMessage('[ADMIN razzzi -> me] digging stop', opts),
    { sender: 'razzzi', text: 'digging stop' }
  )
  assert.deepStrictEqual(
    parsePrivateMessage('[Zipp_404 -> Tintin] drop all', opts),
    { sender: 'Zipp_404', text: 'drop all' }
  )
})
check('vanilla whisper format and non-private lines', () => {
  const opts = { meName: 'Tintin', allowlist: ['Zipp_404', 'razzzi'] }
  assert.deepStrictEqual(
    parsePrivateMessage('Zipp_404 whispers to you: dig', opts),
    { sender: 'Zipp_404', text: 'dig' }
  )
  assert.strictEqual(parsePrivateMessage('<Zipp_404> hello everyone', opts), null)
  assert.strictEqual(parsePrivateMessage('Zipp_404 joined the game', opts), null)
})

// ---- cardinal snap (mineflayer yaw: 0=north, +90deg=west, 180=south, -90deg=east)
check('cardinal snap from exact facings', () => {
  assert.deepStrictEqual(snapToCardinal(0).step, { x: 0, z: -1 }) // north
  assert.deepStrictEqual(snapToCardinal(Math.PI / 2).step, { x: -1, z: 0 }) // west
  assert.deepStrictEqual(snapToCardinal(Math.PI).step, { x: 0, z: 1 }) // south
  assert.deepStrictEqual(snapToCardinal(-Math.PI / 2).step, { x: 1, z: 0 }) // east
})
check('cardinal snap straightens diagonal facings to nearest cardinal', () => {
  const deg = Math.PI / 180
  assert.deepStrictEqual(snapToCardinal(20 * deg).step, { x: 0, z: -1 }) // mostly north
  assert.deepStrictEqual(snapToCardinal(70 * deg).step, { x: -1, z: 0 }) // mostly west
  assert.deepStrictEqual(snapToCardinal(160 * deg).step, { x: 0, z: 1 }) // mostly south
  assert.deepStrictEqual(snapToCardinal(-160 * deg).step, { x: 0, z: 1 }) // mostly south
  assert.deepStrictEqual(snapToCardinal(-70 * deg).step, { x: 1, z: 0 }) // mostly east
  // snapped yaw points exactly along the step
  const s = snapToCardinal(20 * deg)
  assert.ok(Math.abs(s.yaw) < 1e-9)
})

// ---- digging target block (in front, eye level = feet+1)
check('digging target is the second block in front', () => {
  assert.deepStrictEqual(
    diggingTargetPos({ x: 100.5, y: 64, z: 200.5 }, { x: 0, z: -1 }),
    { x: 100, y: 65, z: 199 }
  )
  assert.deepStrictEqual(
    diggingTargetPos({ x: -10.2, y: 70.9, z: 5.8 }, { x: 1, z: 0 }),
    { x: -10, y: 71, z: 5 }
  )
  assert.deepStrictEqual(
    diggingTargetPos({ x: 0.1, y: 64, z: 0.1 }, { x: 0, z: 1 }),
    { x: 0, y: 65, z: 1 }
  )
})

// ---- pickaxe tiers
check('pickaxe tier ranking', () => {
  assert.ok(pickaxeTier('netherite_pickaxe') > pickaxeTier('diamond_pickaxe'))
  assert.ok(pickaxeTier('diamond_pickaxe') > pickaxeTier('iron_pickaxe'))
  assert.ok(pickaxeTier('iron_pickaxe') > pickaxeTier('stone_pickaxe'))
  assert.ok(pickaxeTier('stone_pickaxe') > pickaxeTier('wooden_pickaxe'))
  assert.strictEqual(pickaxeTier('cobblestone'), 0)
  assert.strictEqual(pickaxeTier('diamond_sword'), 0)
})

// ---- relay decision: server bracket messages must reach Discord
check('server bracket messages relay to Discord', () => {
  const opts = { meName: 'Tintin', allowlist: ['Zipp_404', 'razzzi'], loginCommand: '/login secret' }
  assert.strictEqual(relayDecision('[Server] Restart in 5 minutes', opts).action, 'relay')
  assert.strictEqual(relayDecision('[HavenCraft] Vote party at spawn!', opts).action, 'relay')
  assert.strictEqual(relayDecision('[!] Tintin joined the game', opts).action, 'relay')
  assert.strictEqual(relayDecision('Welcome Tintin to HavenCraft', opts).action, 'relay')
  assert.strictEqual(relayDecision('ELITE Zipp_404 » hello', opts).action, 'relay')
})

check('relay decision marks whispers, drops echoes and the login command', () => {
  const opts = {
    meName: 'Tintin',
    allowlist: ['Zipp_404', 'razzzi'],
    loginCommand: '/login secret',
    lastBotSayText: 'hello from panel',
    lastBotSayAt: 100000,
    now: 101000
  }
  const w = relayDecision('[Zipp_404 -> Tintin] dig', opts)
  assert.strictEqual(w.action, 'whisper')
  assert.strictEqual(w.sender, 'Zipp_404')
  assert.strictEqual(relayDecision('hello from panel', opts).action, 'skip')
  assert.strictEqual(relayDecision('/login secret', opts).action, 'skip')
  assert.strictEqual(relayDecision('', opts).action, 'skip')
})


// ---- Madara-style relay format (lib/relay-format.js)
check('player chat relays as <Name> message, rank/team tags stripped', () => {
  assert.strictEqual(formatRelayLine('Elite ELITE Fardinax » kiyer level').text, '<Fardinax> kiyer level')
  assert.strictEqual(formatRelayLine('PLAYER NAPA_EXTEND [Newbie] » srry').text, '<NAPA_EXTEND> srry')
  assert.strictEqual(formatRelayLine('[ADMIN] SaimongamerZ » hi').text, '<SaimongamerZ> hi')
  assert.strictEqual(formatRelayLine('MEDIA Exoriccc [ELITE] » hello').text, '<Exoriccc> hello')
  assert.strictEqual(formatRelayLine('<Zipp_404> hello').text, '<Zipp_404> hello')
  // known sender never duplicates the decorated prefix
  assert.strictEqual(
    formatRelayLine('PLAYER SABBIR8790 [Newbie] » yoo', 'SABBIR8790').text,
    '<SABBIR8790> yoo')
})

check('broadcast/ban/server/join-leave lines pass through readable', () => {
  for (const line of [
    '[Server] Restart in 5 minutes',
    'Nether opens in 10 minutes!',
    'DEADLIESTkiller was banned by ULTRON',
    'Zipp_404 joined the game',
    'Zipp_404 left the game',
    '<TEAM> NAPA_EXTEND has joined team LEAGUE'
  ]) {
    const r = formatRelayLine(line)
    assert.strictEqual(r.text, line)
    assert.strictEqual(r.isPlayerChat, false)
  }
})

check('private messages relay marked [PM], mentions cannot ping', () => {
  assert.strictEqual(formatPrivateMessage('Zipp_404', 'dig'), '[PM] <Zipp_404> dig')
  assert.strictEqual(formatPrivateMessage('razzzi', 'hello @everyone'), '[PM] <razzzi> hello @everyone')
  assert.strictEqual(sanitizeMentions('hi @everyone'), 'hi @\u200beveryone')
})

console.log(`\nAll ${passed} logic tests passed.`)
