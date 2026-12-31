# AFK Bot

A basic Minecraft AFK/digging bot for Tamim Bhai (Zipp_404) on the
HavenCraft server, controlled from a private Discord server's
`#bot-panel` channel.

The bot stands AFK in game and can dig a stone farm continuously. It
reconnects automatically if the connection drops (internet error, kick,
server restart) and keeps retrying until it is back in game. If digging
was ON when it disconnected, digging resumes automatically after rejoin
and login — nobody has to send the command again. Digging only stops
when it is explicitly toggled off. (A full process restart resets
digging to OFF.)

## Discord panel

The `#bot-panel` channel is fully linked in-game chat:

- **Plain text** typed in the panel goes straight to in-game chat,
  exactly as typed. Slash commands work too — typing `/rtp` in the
  panel runs `/rtp` in game. Any in-game command can be run this way.
- The panel has no user allowlist (the Discord server is private), so
  anyone in the panel can control the bot.

Special commands:

| Command | What it does |
| --- | --- |
| `!dig` | Toggle digging on/off (confirm reply both ways) |
| `!drop all` | Drop the whole inventory in the facing direction |
| `!p` or `playerlist` | Online players card (auto-deletes after 1 minute) |
| `!s` or `status` | Status card with position, health, hunger, nearby players/entities and the bot's inventory (auto-deletes after 1 minute) |
| `/logout` or `!logout` | Leave the server and stay offline — hosting and Discord stay online, no auto-reconnect, digging stops (its on/off state is kept). Frees the account for use from a launcher |
| `/login` or `!login` | Join the server again — AuthMe login runs, AFK resumes, and digging resumes only if it was ON before the logout |

While logged out, any other panel message just gets a
`Bot is offline. Send /login to join again.` reply. `/login` and
`/logout` are exact-match only: typing `/login <password>` in the
panel still relays to the game as an AuthMe command.

Everything in game is relayed back into the panel — it is the single
main channel:

- Player chat in Madara style: `<PlayerName> message` (rank/team tags
  stripped).
- Broadcasts, bans, server/system lines and join/leave lines, readable
  as-is.
- Private messages to the bot, clearly marked:
  `[PM] <PlayerName> message`. (The /msg commands below still work;
  the PM is shown in the panel as well.)

The `#general-chat` channel receives **only** one thing: the Tamim
mention alert when XP bottles finish / pickaxe repair fails (see
below). Nothing else is ever sent there.

## In-game /msg commands

Only **Zipp_404** and **razzzi** can drive the bot by whisper; everyone
else's commands are ignored (their PM still shows in the panel).

| /msg command | What it does |
| --- | --- |
| `dig` | Start digging, replies `digging start` |
| `digging stop` | Stop digging, replies `digging stop` |
| `drop all` | Drop everything, replies `All items dropped.` |

## Digging behaviour

On start the bot auto-equips the best pickaxe in its inventory, snaps
its facing to the nearest cardinal direction, aims at the centre of
the block directly in front at eye level (the second block), and digs
it continuously as it regenerates — ideal for a stone farm. If the
inventory fills up while digging, cobblestone/stone stacks are dropped
in the facing direction and digging continues; pickaxes, tools and
armor are never dropped that way.

### Pickaxe repair (Mending required)

The pickaxe **must have the Mending enchantment**, and its inventory
should be stocked with **XP bottles** (`experience_bottle`). One
pickaxe plus bottles is all it needs — no spare pickaxes.

When the pickaxe's remaining durability falls to **15**, digging pauses
and the bot repairs it: it throws XP bottles at its feet in batches of
5, re-equipping the pickaxe after each batch so Mending absorbs the XP
into it, and keeps going until the pickaxe is fully repaired. Then it
re-aims and digging resumes automatically. If the bot rejoins after a
disconnect with durability already low, it repairs first, then digs.

Safeguards — the pickaxe is never allowed to break:

- If durability does not increase after the first batch of bottles
  (the pickaxe probably has no Mending), the bot stops wasting
  bottles, turns digging OFF, and mentions Tamim in #general-chat.
- If XP bottles run out before full repair but durability is back
  above 15, digging resumes. Next time durability hits 15 with no
  bottles left, digging turns OFF and Tamim is mentioned in #general-chat
  to refill bottles.

Note: Mending repairs a random damaged held/worn item, so Mending
armor worn by the bot may share some XP. For fastest pickaxe repair,
avoid giving the bot other damaged Mending gear.

## Render setup

1. Create a new **Web Service** on Render from this public repository.
2. Settings:
   - **Root Directory:** *(leave empty — repo root)*
   - **Build Command:** `npm install`
   - **Start Command:** `node bot.js`
3. Add the three environment variables below (Environment tab).
4. Deploy. The health page replies `AFK bot is running.` — point
   UptimeRobot at the service URL (every 5 minutes) to keep the free
   service awake.

## Environment variables

Only three. Everything else (server address, port, panel channel,
/msg allowlist) is hardcoded in `bot.js`. No secrets are in the code.

| Variable | Value |
| --- | --- |
| `MC_USER` | The Minecraft username the bot joins with |
| `MC_LOGIN_CMD` | The full AuthMe login command, e.g. `/login <password>` |
| `DISCORD_TOKEN` | The Discord bot token |

If any of the three is missing, the bot logs a clear error naming the
missing variable and keeps the health page up reporting the problem,
instead of crash-looping.
