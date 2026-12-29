'use strict'
// Render playerlist + status card previews with mock data, to check the
// card design (and the status card's inventory section) without a server.
// Run: node scripts/make-previews.js
const fs = require('fs')
const path = require('path')
const { buildPlayerlistCard, buildStatusCard } = require('../bot.js')

async function main () {
  const players = [
    { name: 'Zipp_404', ping: 23 },
    { name: 'razzzi', ping: 41 },
    { name: 'alxxq', ping: 87 },
    { name: '.Rafi_PRX', ping: 132 },
    { name: 'Madara_1ea', ping: 18 },
    { name: 'Kitsuroo', ping: null },
    { name: 'Fardinax', ping: 64 }
  ]
  const playerlist = await buildPlayerlistCard(players)
  if (!playerlist) throw new Error('playerlist card returned null (sharp unavailable?)')
  const p1 = path.join(__dirname, '..', 'preview-playerlist.png')
  fs.writeFileSync(p1, playerlist)
  console.log(`wrote ${p1} (${playerlist.length} bytes)`)

  const status = await buildStatusCard({
    position: '128 · 64 · -342',
    block: 'Stone',
    health: 20,
    food: 18,
    nearbyPlayers: ['Zipp_404'],
    entities: [['Cow', 3], ['Zombie', 1]],
    inventory: [
      ['Cobblestone', 1728],
      ['Stone', 320],
      ['Diamond Pickaxe', 1],
      ['Iron Pickaxe', 1],
      ['Bread', 24],
      ['Torch', 64],
      ['Oak Log', 37]
    ]
  })
  if (!status) throw new Error('status card returned null (sharp unavailable?)')
  const p2 = path.join(__dirname, '..', 'preview-status.png')
  fs.writeFileSync(p2, status)
  console.log(`wrote ${p2} (${status.length} bytes)`)
}

main().then(() => process.exit(0)).catch((e) => {
  console.error('FAILED:', e)
  process.exit(1)
})
