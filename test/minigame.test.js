const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { MessageFlags, ButtonStyle } = require('discord.js');

const media = require('../src/media');
media.thumbnail = async () => 'https://cdn.test/icon.png';
const minigame = require('../src/minigame');

const games = ['FISH IT', 'Tower Defense', 'Pet Simulator', 'Blox Fruits', 'Doors'];

function setup() {
  const db = new DatabaseSync(':memory:');
  db.exec(
    'CREATE TABLE categories(guild TEXT, key TEXT, name TEXT, link TEXT, PRIMARY KEY(guild,key))',
  );
  const add = db.prepare('INSERT INTO categories VALUES(?,?,?,?)');
  for (const name of games)
    add.run('g', name.toLowerCase(), name, 'https://www.roblox.com/games/1/' + name.replace(/ /g, '-'));
  add.run('g', 'tanpa link', 'Tanpa Link', '');
  add.run('other', 'x', 'Server Lain', 'https://www.roblox.com/games/2/x');

  let listener;
  minigame.install({ on: (event, cb) => (listener = cb) }, db);
  return { db, run: (i) => listener(i) };
}

let channel = 0;
function slash(sub) {
  return {
    guildId: 'g',
    channelId: 'c' + ++channel,
    commandName: 'minigame',
    isChatInputCommand: () => true,
    isButton: () => false,
    options: { getSubcommand: () => sub },
    deferReply: async () => {},
    editReply: async function (data) {
      this.sent = data;
      return { edit: async () => {} };
    },
    reply: async function (data) {
      this.sent = data;
    },
  };
}

function click(id, index) {
  return {
    guildId: 'g',
    user: { id: 'u1' },
    customId: 'minigame:pick:' + id + ':' + index,
    isChatInputCommand: () => false,
    isButton: () => true,
    reply: async function (data) {
      this.replyData = data;
    },
    update: async function (data) {
      this.updated = data;
    },
  };
}

test('petunjuk menyamarkan nama dan pilihan unik', () => {
  assert.equal(minigame.masked('FISH IT'), 'F___ I_');
  assert.equal(minigame.masked('Blox Fruits'), 'B___ F_____');
  const picks = minigame.pick(games, 4);
  assert.equal(picks.length, 4);
  assert.equal(new Set(picks).size, 4);
  assert.equal(minigame.pick(games.slice(0, 2), 4).length, 2);
});

test('ronde hanya memakai kategori server berlink Roblox, butuh minimal empat', async () => {
  const { db, run } = setup();
  const start = slash('start');
  await run(start);
  const box = start.sent.components[0].toJSON();
  assert.equal(start.sent.flags, MessageFlags.IsComponentsV2);
  assert.equal(box.components[0].type, 10);
  assert.equal(box.components[1].type, 12);
  const row = box.components.find((c) => c.type === 1).components;
  assert.equal(row.length, 4);
  assert.ok(row.every((b) => b.style === ButtonStyle.Secondary));
  for (const b of row) assert.ok(games.includes(b.label), b.label);

  const blocked = slash('start');
  blocked.channelId = start.channelId;
  await run(blocked);
  assert.match(blocked.sent.content, /Masih ada ronde/);

  const small = new DatabaseSync(':memory:');
  small.exec('CREATE TABLE categories(guild TEXT, key TEXT, name TEXT, link TEXT)');
  small.prepare('INSERT INTO categories VALUES(?,?,?,?)').run(
    'g',
    'a',
    'A',
    'https://www.roblox.com/games/1/a',
  );
  let listener;
  minigame.install({ on: (e, cb) => (listener = cb) }, small);
  const empty = slash('start');
  await listener(empty);
  assert.match(empty.sent.content, /minimal 4 kategori/);
  small.close();
  db.close();
});

test('jawaban salah ditolak, benar menambah poin sekali, papan peringkat', async () => {
  const { db, run } = setup();
  const start = slash('start');
  await run(start);
  const row = start.sent.components[0].toJSON().components.find((c) => c.type === 1).components;
  const id = row[0].custom_id.split(':')[2];

  let winner = -1;
  for (let index = 0; index < 4; index++) {
    const i = click(id, index);
    await run(i);
    if (i.updated) {
      winner = index;
      break;
    }
    assert.match(i.replyData.content, /Salah/);
    assert.equal(i.replyData.flags, MessageFlags.Ephemeral);
  }
  assert.ok(winner >= 0);

  const again = click(id, winner);
  await run(again);
  assert.match(again.replyData.content, /sudah selesai/);

  assert.deepEqual(
    db.prepare('SELECT user,wins FROM minigame_scores WHERE guild=?').all('g').map((s) => ({ ...s })),
    [{ user: 'u1', wins: 1 }],
  );

  const board = slash('top');
  await run(board);
  assert.match(board.sent, /Papan peringkat/);
  assert.match(board.sent, /<@u1>/);
  db.close();
});
