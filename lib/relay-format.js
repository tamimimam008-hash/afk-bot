'use strict'
// Madara-style Discord relay formatting for Tintin (adapted from MCBOT).
//
// Pure functions only — no Discord, no mineflayer — so the format rules
// can be unit-tested (see test/logic.test.js).
//
// Player chat relays as exactly "<PlayerName> message": rank, team and
// tag decoration from the in-game format ("Elite ELITE Fardinax » hi",
// "PLAYER NAPA_EXTEND [Newbie] » hi") is stripped. Server/system lines
// (broadcasts, bans, join/leave, announcements) pass through as readable
// text, unchanged apart from colour-code removal. Private messages to
// the bot relay clearly marked: "[PM] <PlayerName> message".
//
// No mention pings from relayed text: every @ is neutralised here, and
// bot.js also sends with allowedMentions restricted to match. The only
// Discord ping this bot ever sends is the Tamim repair alert in
// #general-chat (mentionTamim in bot.js).

function stripColors (s) {
  return String(s || '').replace(/§[0-9a-fk-or]/gi, '')
}

// Stop @everyone / @here / user mentions in relayed text from pinging.
function sanitizeMentions (s) {
  return String(s).replace(/@/g, '@\u200b')
}

function escapeRegExp (s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

const USERNAME_RE = /^\.?[A-Za-z0-9_]{3,16}$/

function cleanNameToken (tok) {
  return String(tok || '').replace(/^[^A-Za-z0-9_.]+/, '').replace(/[^A-Za-z0-9_]+$/, '')
}

// Extract the player name from the decorated prefix before "»":
// drop bracketed tags ("[Newbie]", "[ELITE]", "[ADMIN]") wherever they
// sit, then the last remaining token is the name — everything before
// it is team/rank decoration. Returns null if that token is not
// username-shaped (then the line is treated as a system line).
function nameFromPrefix (prefix) {
  const tokens = String(prefix || '')
    .split(/\s+/)
    .filter(tok => tok && !/^\[.*\]$/.test(tok))
  if (!tokens.length) return null
  const name = cleanNameToken(tokens[tokens.length - 1])
  return USERNAME_RE.test(name) ? name : null
}

// Format one raw in-game line for Discord.
// Returns { text, playerName, message, isPlayerChat } where message is
// the chat text without decoration (null for system lines).
function formatRelayLine (raw, senderName) {
  const clean = stripColors(raw).trim()
  const sender = senderName && USERNAME_RE.test(String(senderName).trim())
    ? String(senderName).trim()
    : null

  // HavenCraft chat format: "<decoration> Name [tag] » message".
  const arrow = clean.indexOf('»')
  if (arrow > 0) {
    const message = clean.slice(arrow + 1).trim()
    const name = sender || nameFromPrefix(clean.slice(0, arrow))
    if (name) {
      return { text: `<${name}> ${message}`, playerName: name, message, isPlayerChat: true }
    }
    return { text: clean, playerName: null, message: null, isPlayerChat: false }
  }

  // Vanilla chat format: "<Name> message". System tags in the same
  // shape ("<TEAM> ...", "<Shards> ...") are not players.
  const vanilla = clean.match(/^<(\.?[A-Za-z0-9_]{3,16})>\s*([\s\S]*)$/)
  if (vanilla && !['team', 'server', 'havencraft', 'shards'].includes(vanilla[1].toLowerCase())) {
    const name = sender || vanilla[1]
    const message = vanilla[2].trim()
    return { text: `<${name}> ${message}`, playerName: name, message, isPlayerChat: true }
  }

  if (sender) {
    // Known sender but an undecorated/colon format, e.g.
    // "RANK Name: message" or "Name message". Only strip a prefix when
    // the sender's name sits in the first few tokens (the decoration
    // area) so a message that merely mentions the sender later on is
    // never cut.
    const nameRe = new RegExp(
      '(^|\\s)' + escapeRegExp(sender) + '(?=$|[\\s:>\\-])', 'i')
    const m = clean.match(nameRe)
    if (m && clean.slice(0, m.index).trim().split(/\s+/).filter(Boolean).length <= 4) {
      const rest = clean.slice(m.index + m[0].length).replace(/^\s*[:>\-]\s*/, '').trim()
      if (rest) {
        return { text: `<${sender}> ${rest}`, playerName: sender, message: rest, isPlayerChat: true }
      }
    }
    return { text: `<${sender}> ${clean}`, playerName: sender, message: clean, isPlayerChat: true }
  }

  // Server/system line (broadcast, ban, join/leave, announcement):
  // readable text as-is.
  return { text: clean, playerName: null, message: null, isPlayerChat: false }
}

// Private message TO the bot, clearly marked for the panel.
function formatPrivateMessage (sender, text) {
  const name = String(sender || '').trim() || 'unknown'
  return `[PM] <${name}> ${stripColors(text).trim()}`
}

module.exports = {
  formatRelayLine,
  formatPrivateMessage,
  sanitizeMentions
}
