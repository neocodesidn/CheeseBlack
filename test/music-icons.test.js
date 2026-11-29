const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { ChannelType, MessageFlags, ButtonStyle, Collection } = require('discord.js');
const music = require('../src/music');
const icons = require('../src/icons');
const { iconsFor, musicIconsFor } = require('../src/media');

test('36 PNG server dapat dipasang, instalasi ulang melewati nama yang sama', async () => {
  const rows = await icons.catalog();
  assert.equal(rows.length, 36);
  const known = [];
  const rest = {
    get: async () => known,
    post: async (route, { body }) => {
      assert.equal(route, '/guilds/123/emojis');
      assert.ok(body.image.startsWith('data:image/png;base64,iVBOR'));
      known.push({ name: body.name });
    },
  };
  const run = (rows) => icons.upload(rest, '123', rows, async () => {}, Date.now() + 60000);
  assert.deepEqual(await run(rows.slice(0, 1)), { added: 1, skipped: 0 });
  assert.deepEqual(await run(rows), { added: 35, skipped: 1 });
  assert.deepEqual(await run(rows), { added: 0, skipped: 36 });
});
test('modal bulk, panel publik, rollback duplikat, navigasi in-place dan hapus', async () => {
  let listener, reply, updated, modal, sent;
  const db = new DatabaseSync(':memory:');
  const guild = { iconURL: () => 'https://example.org/server.png' };
  const channel = {
    guild,
    type: ChannelType.GuildText,
    send: async (data) => {
      sent = data;
      return { id: 'panel' };
    },
    messages: {
      edit: async (_id, data) => {
        sent = data;
      },
    },
  };
  const client = {
    once() {},
    on(_e, cb) {
      listener = cb;
    },
    channels: { fetch: async () => channel },
  };
  music.install(client, db);
  const interact = async (sub, opts = {}) => {
    reply = undefined;
    updated = undefined;
    const i = {
      guild,
      guildId: 'guild',
      user: { id: '123456789012345678' },
      channelId: 'channel',
      channel,
      commandName: 'music',
      memberPermissions: { has: () => true },
      isChatInputCommand: () => Boolean(sub),
      isAutocomplete: () => false,
      isButton: () => false,
      isStringSelectMenu: () => false,
      options: { getSubcommand: () => sub, getString: n => n === 'category' ? null : 'test' },
      reply: async (data) => {
        reply = data;
      },
      editReply: async (data) => {
        reply = data;
      },
      deferReply: async () => {
        i.deferred = true;
      },
      showModal: async (data) => {
        modal = data.toJSON();
      },
      update: async (data) => {
        updated = data;
      },
      ...opts,
    };
    await listener(i);
  };
  const bulk = (text) =>
    interact('', { customId: 'music:bulk', fields: { getTextInputValue: () => text } });
  const count = () => db.prepare('SELECT count(*) AS n FROM music_tracks').get().n;
  await interact('panel');
  await interact('bulk');
  assert.equal(modal.custom_id, 'music:bulk:Umum');
  await bulk(Array.from({ length: 11 }, (_, idx) => `${100 + idx} | Lagu ${String(idx + 1).padStart(2, '0')}`).join('\n'));
  assert.equal(count(), 11);
  assert.match(JSON.stringify(sent.components[0].toJSON()), /Lagu 01/);
  const metadata = () => db.prepare('SELECT * FROM music_catalog_info WHERE guild=?').get('guild');
  const first = metadata();
  assert.equal(first.uploader, '123456789012345678');
  assert.ok(first.updated > 0);
  const box = sent.components[0].toJSON();
  assert.equal(box.components[0].accessory.media.url, guild.iconURL());
  assert.equal(box.components.filter(c=>c.type === 14 && c.spacing === 1 && c.divider).length,2);
  assert.match(box.components.at(-1).content, /<@123456789012345678>/);
  assert.match(box.components.at(-1).content, /WIB/);
  await bulk('789 | Lagu C\n100 | Nama lain');
  assert.equal(count(), 11);
  assert.deepEqual(metadata(), first);
  await interact('', {
    customId: 'music:page:1',
    isButton: () => true,
    memberPermissions: { has: () => false },
  });
  assert.equal(reply, undefined);
  assert.ok(updated);
  assert.match(JSON.stringify(updated.components[0].toJSON()), /Lagu 11/);
  await interact('', {
    customId: 'music:filter',
    isStringSelectMenu: () => true,
    values: ['c:Umum'],
    memberPermissions: { has: () => false },
  });
  assert.equal(reply, undefined);
  assert.ok(updated);
  assert.match(JSON.stringify(updated.components[0].toJSON()), /Umum/);
  await interact('delete', {user:{id:'other-admin'}, options:{getSubcommand:()=>'delete', getString:()=>'Lagu 01'}});
  assert.equal(metadata().uploader, first.uploader);
  assert.equal(count(), 10);
  assert.ok(!JSON.stringify(sent.components[0].toJSON()).includes('Lagu 01'));
  await interact('add', { memberPermissions: { has: () => false } });
  assert.match(reply.content, /administrator/);
  db.close();
});
test('panel 11 lagu menampilkan Next/Prev dan berpindah ke halaman dua', () => {
  const ten = Array.from({ length: 10 }, (_, i) => ({ id: String(i + 1), name: 'Lagu ' + (i + 1) }));
  const boxTen = music.render(ten, 0).components[0].toJSON();
  assert.equal(boxTen.components.flatMap((c) => c.components || []).filter((c) => c.type === 2).length, 0);
  const eleven = Array.from({ length: 11 }, (_, i) => ({ id: String(i + 1), name: 'Lagu ' + (i + 1) }));
  const box = music.render(eleven, 1).components[0].toJSON();
  assert.match(JSON.stringify(box), /Page 2 \/ 2/);
  assert.match(box.components[3].content, /^\*\*11 · Lagu 11\*\*\n└ `11`$/);
  const buttons = box.components.flatMap((c) => c.components || []).filter((c) => c.type === 2);
  assert.deepEqual(buttons.map((b) => b.label), ['Prev', 'Page 2 / 2', 'Next']);
  assert.equal(buttons[0].disabled, false);
  assert.equal(buttons[2].disabled, true);
});

test('footer katalog lama jujur, footer baru memakai hari dan jam Jakarta', () => {
  const legacy = music.render([]).components[0].toJSON();
  assert.equal(legacy.accent_color, undefined);
  assert.match(legacy.components.at(-1).content, /Uploaded by Unknown · Updated Unknown/);
  const known = music.render([], 0, null, { uploader: '123', updated: Date.parse('2026-11-24T19:35:00Z') });
  assert.match(
    known.components[0].toJSON().components.at(-1).content,
    /^-# Uploaded by <@123> · Updated 25 Nov 2026, 02:35 WIB$/,
  );
});

test('panel musik konsisten tanpa warna, select category di bawah, dan format lagu+ID rapi', async () => {
  const existing = new Collection();
  let uploads = 0;
  const app = {
    emojis: {
      fetch: async () => existing,
      create: async ({ name }) => {
        uploads++;
        const e = { name, toString: () => '<:' + name + ':123>' };
        existing.set(name, e);
        return e;
      },
    },
  };
  await iconsFor(app);
  const musicIcons = await musicIconsFor(app);
  assert.equal(uploads, 6);
  const songs = Array.from({ length: 12 }, (_, i) => ({
    id: String(1000 + i),
    name: 'Lagu ' + (i + 1),
    category: 'DJ',
  }));
  const payload = music.render(
    songs,
    0,
    'https://example.org/server.png',
    { uploader: '123', updated: Date.parse('2026-11-24T19:35:00Z') },
    null,
    [{ category: 'DJ', total: 12 }],
    musicIcons,
  );
  assert.equal(payload.flags, MessageFlags.IsComponentsV2);
  const box = payload.components[0].toJSON();
  assert.equal(box.accent_color, undefined);
  assert.deepEqual(box.components.map((c) => c.type), [9, 14, 10, 1, 1, 14, 10]);
  assert.equal(box.components[0].components[0].content, '# <:cheeseblack_robux:123> ROBLOX MUSIC');
  assert.match(box.components[0].components[1].content, /<:cheeseblack_filter:123> \*\*Category:\*\* All Categories/);
  assert.match(box.components[0].components[1].content, /<:cheeseblack_products:123> \*\*Tracks:\*\* 12 · Page 1 \/ 2/);
  assert.match(box.components[2].content, /^\*\*01 · Lagu 1\*\*\n└ `1000`\n\n\*\*02 · Lagu 2\*\*\n└ `1001`/);
  assert.doesNotMatch(box.components[2].content, /Lagu 11/);
  const buttons = box.components[3].components;
  assert.deepEqual(buttons.map((b) => b.label), ['Prev', 'Page 1 / 2', 'Next']);
  assert.ok(buttons.every((b) => b.style === ButtonStyle.Secondary));
  assert.equal(box.components[4].components[0].custom_id, 'music:filter');
  assert.equal(
    box.components.at(-1).content,
    '-# <:cheeseblack_community:123> Uploaded by <@123> · <:cheeseblack_calendar:123> Updated 25 Nov 2026, 02:35 WIB',
  );
});

test('database lama: pindah kategori mempertahankan ID, panel, uploader, dan data server lain setelah restart', async () => {
  const {mkdtempSync,rmSync}=require('node:fs');
  const {tmpdir}=require('node:os');
  const {join}=require('node:path');
  const folder=mkdtempSync(join(tmpdir(),'music-v1-'));
  const file=join(folder,'game.sqlite');
  let db=new DatabaseSync(file), listener, response;
  const client={on(event,cb){listener=cb;},once(){},channels:{fetch:async()=>({messages:{edit:async()=>{}}})}};
  async function interact(sub,values={},extra={}) {
    const i={guildId:'A',commandName:'music',user:{id:'admin'},memberPermissions:{has:()=>true},
      isChatInputCommand:()=>Boolean(sub),isAutocomplete:()=>false,isButton:()=>false,isStringSelectMenu:()=>false,
      options:{getSubcommand:()=>sub,getString:name=>values[name]??null},
      reply:async data=>{response=data;},editReply:async data=>{response=data;},
      deferReply:async()=>{i.deferred=true;},...extra};
    await listener(i);
  }
  try {
    db.exec(`CREATE TABLE music_tracks(guild TEXT NOT NULL,id TEXT NOT NULL,name TEXT NOT NULL,
      key TEXT NOT NULL,PRIMARY KEY(guild,id),UNIQUE(guild,key));
      INSERT INTO music_tracks VALUES('A','123','Lagu lama','lagu lama'),('B','123','Lagu lain','lagu lain');
      CREATE TABLE music_catalog_info(guild TEXT PRIMARY KEY,uploader TEXT,updated INTEGER NOT NULL);
      INSERT INTO music_catalog_info VALUES('A','pengunggah-asli',25);
      CREATE TABLE music_panels(guild TEXT PRIMARY KEY,channel TEXT NOT NULL,message TEXT NOT NULL);
      INSERT INTO music_panels VALUES('A','channel','message');`);
    music.install(client,db);
    const song=(guild)=>db.prepare('SELECT * FROM music_tracks WHERE guild=? AND id=?').get(guild,'123');
    assert.equal(song('A').category,'Umum');
    await interact('move',{category:' Galau ',namemusic:'Lagu lama'});
    assert.equal(song('A').category,'Galau');
    assert.equal(db.prepare('SELECT uploader FROM music_catalog_info WHERE guild=?').get('A').uploader,'pengunggah-asli');
    await interact('',{}, {customId:'music:bulk:galau',fields:{getTextInputValue:()=> '234 | Lagu kedua'}});
    await interact('add',{category:'DJ',id:'345',namemusic:'Beat'});
    await interact('list',{category:'GALAU'});
    const listText=response.components[0].toJSON().components[3].content;
    assert.match(listText,/\*\*01 · Lagu kedua\*\*\n└ `234`/);
    assert.match(listText,/\*\*02 · Lagu lama\*\*\n└ `123`/);
    assert.doesNotMatch(listText,/Beat/);
    await interact('move',{category:'Dangdut',namemusic:'Beat'},{memberPermissions:{has:()=>false}});
    assert.match(response.content,/administrator/);
    assert.equal(song('B').category,'Umum');
    db.close();db=new DatabaseSync(file);
    music.install(client,db);
    assert.deepEqual({...song('A')},{guild:'A',id:'123',name:'Lagu lama',key:'lagu lama',category:'Galau'});
    assert.equal(db.prepare('SELECT message FROM music_panels').get().message,'message');
  } finally {db.close();rmSync(folder,{recursive:true});}
});

test('panel menampilkan maksimal 10 lagu per halaman dan select category berada di bawah daftar lagu', () => {
  const songs = Array.from({length:13}, (_,i)=>({id:String(i+1),name:'Track '+(i+1)}));
  const parts=music.render(songs,0,null,{},'DJ',[{category:'DJ',total:13}]).components[0].toJSON().components;
  const filter=parts.findIndex(x=>x.components?.some(y=>y.custom_id==='music:filter'));
  const preview=parts.findIndex(x=>x.content?.includes('Track 1'));
  assert.ok(preview>=0 && filter>preview);
  assert.match(parts[preview].content,/\*\*10 · Track 10\*\*\n└ `10`/);
  assert.doesNotMatch(parts[preview].content,/Track 11/);
});
