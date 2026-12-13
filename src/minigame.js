const {
  SlashCommandBuilder,
  InteractionContextType,
  MessageFlags: F,
  ContainerBuilder,
  TextDisplayBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  escapeMarkdown,
} = require('discord.js');
const { randomBytes } = require('node:crypto');
const { thumbnail } = require('./media');
const { wib } = require('./content');

const SECONDS = 30;
const rounds = new Map(); // round id -> round; in-memory only, restart drops unfinished rounds
const channels = new Map(); // channel id -> running round id

const masked = (name) => name.replace(/\S+/g, (w) => w[0] + '_'.repeat(w.length - 1));

function pick(items, count) {
  const copy = items.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy.slice(0, count);
}

function buttons(round, state) {
  return new ActionRowBuilder().addComponents(
    round.choices.map((name, index) =>
      new ButtonBuilder()
        .setCustomId('minigame:pick:' + round.id + ':' + index)
        .setLabel(name.slice(0, 80))
        .setStyle(state === 'won' && name === round.answer ? ButtonStyle.Success : ButtonStyle.Secondary)
        .setDisabled(state !== 'playing'),
    ),
  );
}

function view(round, state, winner) {
  const box = new ContainerBuilder().addTextDisplayComponents(
    new TextDisplayBuilder().setContent('# 🎮 GUESS THE GAME'),
  );
  if (round.image)
    box.addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems(
        new MediaGalleryItemBuilder().setURL(round.image).setDescription('Ikon game rahasia'),
      ),
    );
  box
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        state === 'playing'
          ? 'Tebak nama game dari ikonnya. **' +
            SECONDS +
            ' detik**, siapa cepat dia dapat.' +
            (round.image ? '' : '\nPetunjuk: `' + masked(round.answer) + '`')
          : state === 'won'
            ? 'Dijawab oleh <@' + winner + '> · **' + escapeMarkdown(round.answer) + '**'
            : 'Waktu habis · jawabannya **' + escapeMarkdown(round.answer) + '**',
      ),
    )
    .addActionRowComponents(buttons(round, state))
    .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small))
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent('-# Guess the Roblox Game · ' + wib(round.started)),
    );
  return { components: [box], flags: F.IsComponentsV2, allowedMentions: { parse: [] } };
}

async function close(round, state, winner, edit) {
  round.done = true;
  clearTimeout(round.timer);
  rounds.delete(round.id);
  channels.delete(round.channel);
  const payload = view(round, state, winner);
  if (edit) await edit(payload);
  else await round.message?.edit(payload).catch(() => {});
}

const command = new SlashCommandBuilder()
  .setName('minigame')
  .setDescription('Tebak game Roblox dari ikonnya')
  .setContexts(InteractionContextType.Guild)
  .addSubcommand((s) => s.setName('start').setDescription('Mulai satu ronde tebak game'))
  .addSubcommand((s) => s.setName('top').setDescription('Papan peringkat server ini'));

function install(client, db) {
  db.exec(`CREATE TABLE IF NOT EXISTS minigame_scores(
    guild TEXT NOT NULL, user TEXT NOT NULL, wins INTEGER NOT NULL DEFAULT 0, updated INTEGER NOT NULL,
    PRIMARY KEY(guild,user))`);

  const pool = (guild) =>
    [
      ...new Map(
        db
          .prepare("SELECT name,link FROM categories WHERE guild=? AND link IS NOT NULL AND link<>''")
          .all(guild)
          .filter((c) => /roblox\.com\/games\/\d+/.test(c.link))
          .map((c) => [c.name.trim().toLowerCase(), { name: c.name.trim(), link: c.link }]),
      ).values(),
    ];
  const award = (guild, user) =>
    db
      .prepare(
        `INSERT INTO minigame_scores(guild,user,wins,updated) VALUES(?,?,1,?)
         ON CONFLICT(guild,user) DO UPDATE SET wins=wins+1, updated=excluded.updated`,
      )
      .run(guild, user, Date.now());
  const top = (guild) =>
    db
      .prepare('SELECT user,wins FROM minigame_scores WHERE guild=? ORDER BY wins DESC, updated ASC LIMIT 10')
      .all(guild);

  async function start(i) {
    if (channels.has(i.channelId)) throw Error('Masih ada ronde berjalan di channel ini.');
    const games = pool(i.guildId);
    if (games.length < 4)
      throw Error('Butuh minimal 4 kategori dengan link game Roblox. Tambah lewat /game add.');
    const options = pick(games, 4);
    const answer = options[Math.floor(Math.random() * options.length)];
    const round = {
      id: randomBytes(6).toString('hex'),
      channel: i.channelId,
      guild: i.guildId,
      answer: answer.name,
      choices: pick(options, 4).map((game) => game.name),
      image: await thumbnail(answer.link, null),
      started: new Date(),
      done: false,
    };
    rounds.set(round.id, round);
    channels.set(round.channel, round.id);
    round.message = await i.editReply(view(round, 'playing'));
    round.timer = setTimeout(() => {
      close(round, 'timeout').catch((e) => console.error('Minigame:', e.message));
    }, SECONDS * 1000);
    round.timer.unref?.();
  }

  async function answer(i) {
    const [, , id, index] = i.customId.split(':');
    const round = rounds.get(id);
    if (!round || round.done)
      return i.reply({ content: 'Ronde ini sudah selesai.', flags: F.Ephemeral });
    if (round.choices[Number(index)] !== round.answer)
      return i.reply({ content: 'Salah. Coba lagi!', flags: F.Ephemeral });
    award(round.guild, i.user.id);
    await close(round, 'won', i.user.id, (payload) => i.update(payload));
  }

  client.on('interactionCreate', async (i) => {
    const slash = i.isChatInputCommand() && i.commandName === 'minigame';
    const pressed = i.isButton() && i.customId.startsWith('minigame:pick:');
    if (!i.guildId || (!slash && !pressed)) return;
    try {
      if (pressed) return await answer(i);
      await i.deferReply();
      if (i.options.getSubcommand() === 'top') {
        const rows = top(i.guildId);
        if (!rows.length) return await i.editReply('Belum ada pemenang. Mulai dengan /minigame start.');
        return await i.editReply(
          [
            '# 🏆 Papan peringkat',
            ...rows.map((r, n) => n + 1 + '. <@' + r.user + '> · **' + r.wins + '** menang'),
          ].join('\n'),
        );
      }
      return await start(i);
    } catch (e) {
      const content = e.message.slice(0, 1500);
      if (i.deferred) await i.editReply(content).catch(() => {});
      else if (!i.replied) await i.reply({ content, flags: F.Ephemeral }).catch(() => {});
    }
  });
}

module.exports = { command, install, masked, pick };
