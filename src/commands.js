const {
    SlashCommandBuilder,
    EmbedBuilder,
    AttachmentBuilder,
    PermissionFlagsBits,
    ChannelType
} = require('discord.js');

const db = require('./database');
const { CATEGORIES, settingsFor, activeCategories } = require('./audit/core');
const { autoEnabled, syncSessions, liveSeconds } = require('./voice');
const { renderRankCardGif, streakFromDays, todaySaoPaulo } = require('./rankcard');
const music = require('./music');
const { ensureNamedRole, normalize } = require('./roles');

const commands = [
    new SlashCommandBuilder()
        .setName('hub')
        .setDescription('Abrir o Gael Hub Music na call'),

    new SlashCommandBuilder()
        .setName('painel')
        .setDescription('Abrir o Gael Hub Music na call'),

    new SlashCommandBuilder()
        .setName('tocar')
        .setDescription('Tocar música na call: nome da música ou link')
        .addStringOption(option =>
            option.setName('musica')
                .setDescription('Nome da música ou link do YouTube/SoundCloud')
                .setRequired(true)
        ),

    new SlashCommandBuilder()
        .setName('fila')
        .setDescription('Ver a fila de músicas'),

    new SlashCommandBuilder()
        .setName('pular')
        .setDescription('Pular para a próxima música'),

    new SlashCommandBuilder()
        .setName('pausar')
        .setDescription('Pausar ou continuar a música'),

    new SlashCommandBuilder()
        .setName('parar')
        .setDescription('Parar a música e sair da call'),

    new SlashCommandBuilder()
        .setName('volume')
        .setDescription('Ajustar o volume da música (0 a 150)')
        .addIntegerOption(option =>
            option.setName('nivel')
                .setDescription('Volume de 0 a 150')
                .setMinValue(0).setMaxValue(150)
                .setRequired(true)
        ),

    new SlashCommandBuilder()
        .setName('ping')
        .setDescription('Ver latência do Gael'),

    new SlashCommandBuilder()
        .setName('rank')
        .setDescription('Ranking de atividade em voz'),

    new SlashCommandBuilder()
        .setName('perfil')
        .setDescription('Card de nível, XP e ranking de voz')
        .addUserOption(option =>
            option.setName('usuario')
                .setDescription('Ver o card de outra pessoa')
                .setRequired(false)
        ),

    new SlashCommandBuilder()
        .setName('participar')
        .setDescription('Participar do ranking de voz'),

    new SlashCommandBuilder()
        .setName('sairranking')
        .setDescription('Sair do ranking e apagar suas estatísticas'),

    new SlashCommandBuilder()
        .setName('configvoz')
        .setDescription('Autorizar um canal público para o ranking')
        .setDefaultMemberPermissions(
            PermissionFlagsBits.ManageGuild
        )
        .addChannelOption(option =>
            option.setName('canal')
                .setDescription('Canal de voz')
                .addChannelTypes(ChannelType.GuildVoice)
                .setRequired(true)
        ),

    new SlashCommandBuilder()
        .setName('rankauto')
        .setDescription('Ranking de voz automático: detecta todo mundo em call (admin)')
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
        .addBooleanOption(option =>
            option.setName('desativar')
                .setDescription('Desativar o modo automático e voltar ao voluntário')
                .setRequired(false)
        ),

    new SlashCommandBuilder()
        .setName('auditinfo')
        .setDescription('Informações sobre a coleta de atividade')
];

function formatTime(seconds) {
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    return `${h}h ${m}min`;
}

function rankRows(guild) {
    const rows = db.prepare(autoEnabled(guild) ? `
        SELECT user_id, total_seconds FROM voice_stats
        WHERE guild_id = ?
    ` : `
        SELECT s.user_id, s.total_seconds
        FROM voice_stats s
        JOIN voice_optin o
        ON s.guild_id = o.guild_id AND s.user_id = o.user_id
        WHERE s.guild_id = ?
    `).all(guild);
    const totals = new Map(rows.map(r => [r.user_id, r.total_seconds]));
    for (const [userId, seconds] of liveSeconds(guild)) {
        totals.set(userId, (totals.get(userId) ?? 0) + seconds);
    }
    return [...totals.entries()]
        .map(([user_id, total_seconds]) => ({ user_id, total_seconds }))
        .filter(r => r.total_seconds > 0)
        .sort((a, b) => b.total_seconds - a.total_seconds)
        .slice(0, 10);
}

function rankTier(index) {
    if (index === 0) return 'Champion';
    if (index === 1) return 'Emblemático';
    if (index === 2) return 'Top 3';
    return 'Veteran';
}

// Cargos de rank cumulativos no topo: 1º Champion+Emblemático+Top 3,
// 2º Emblemático+Top 3, 3º Top 3, 4º-10º Veteran (sem Veteran nos
// três primeiros).
function rankTiers(index) {
    if (index === 0) return ['Champion', 'Emblemático', 'Top 3'];
    if (index === 1) return ['Emblemático', 'Top 3'];
    if (index === 2) return ['Top 3'];
    return ['Veteran'];
}

const MEDALS = ['🥇', '🥈', '🥉'];

// Embed no estilo da referência: posição, membro, etiqueta do cargo
// (@Champion/@Top 3/@Veteran) e pontos (minutos em call) à direita,
// com o resumo dos cargos embaixo, igual à coluna lateral da imagem.
async function rankEmbed(client, guildId) {
    const rows = rankRows(guildId);
    const guild = client?.guilds?.cache?.get(guildId);
    const names = await Promise.all(rows.map(async row => {
        const member = guild?.members?.cache?.get(row.user_id)
            ?? await guild?.members?.fetch(row.user_id).catch(() => null);
        return member?.displayName ?? `<@${row.user_id}>`;
    }));
    const points = seconds => Math.floor(seconds / 60)
        .toLocaleString('pt-BR');
    const lines = rows.map((row, index) => {
        const place = MEDALS[index] ?? `**${index + 1}**`;
        const name = index === 0 ? `**${names[index]}**` : names[index];
        return `${place} ${name} \`@${rankTier(index)}\` — **${points(row.total_seconds)}** pts (${formatTime(row.total_seconds)})`;
    });
    const tierLine = (label, indexes) => {
        const members = indexes.filter(i => rows[i])
            .map(i => names[i]).join(', ');
        return members ? `**${label}** — ${members}` : null;
    };
    const summary = [
        tierLine('👑 Champion', [0]),
        tierLine('💠 Emblemático', [1]),
        tierLine('🏅 Top 3', [2]),
        tierLine('🎖️ Veteran', [3, 4, 5, 6, 7, 8, 9])
    ].filter(Boolean).join('\n');
    const embed = new EmbedBuilder()
        .setColor('#E84393')
        .setTitle('● Gael Ranked — voz')
        .setDescription(lines.join('\n') || 'Ainda não há estatísticas.')
        .setTimestamp()
        .setFooter({ text: 'Gael • atualiza sozinho a cada minuto' });
    if (summary) {
        embed.addFields({ name: 'Cargos', value: summary });
    }
    const icon = guild?.iconURL?.({ size: 128 });
    if (icon) embed.setThumbnail(icon);
    return embed;
}

// A última mensagem de /rank de cada servidor vira o quadro vivo:
// o bot edita ela sozinho a cada minuto, mesmo após reiniciar.
const RANK_ROLES = [
    { tier: 'Champion', name: 'Champion', color: 0xF1C40F },
    { tier: 'Emblemático', name: 'Emblemático', color: 0x00D4FF },
    { tier: 'Top 3', name: 'Top 3', color: 0xE84393 },
    { tier: 'Veteran', name: 'Veteran', color: 0x7B61FF }
];

// Cargos de rank de call: cria Champion/Emblemático/Top 3/Veteran se não
// existirem e mantém os cargos cumulativos da posição atual
// (1º Champion+Emblemático+Top 3, 2º Emblemático+Top 3, 3º Top 3,
// 4º-10º Veteran). Precisa da permissão
// Gerenciar cargos e do cargo do Gael acima deles na hierarquia.
async function syncRankRoles(client, guildId) {
    const guild = client?.guilds?.cache?.get(guildId);
    if (!guild) return;
    const me = guild.members.me
        ?? await guild.members.fetchMe().catch(() => null);
    if (!me?.permissions?.has('ManageRoles')) {
        console.error('[RANK] sem permissão Gerenciar cargos em', guild.name);
        return;
    }
    await guild.roles.fetch().catch(() => null);
    const roles = new Map();
    for (const spec of RANK_ROLES) {
        const wanted = normalize(spec.name);
        const role = await ensureNamedRole(guild, me, {
            label: spec.name,
            patterns: spec.tier === 'Top 3'
                ? [/^top ?3$/, /\btop ?3\b/]
                : spec.tier === 'Emblemático'
                    ? [/^emblematico$/, /emblematico/, /emblem/]
                    : [new RegExp('^' + wanted + '$'),
                        new RegExp(wanted)],
            createSpec: {
                name: spec.name,
                color: spec.color,
                reason: 'Cargo de rank de call do Gael'
            },
            logPrefix: '[RANK]'
        });
        if (role) roles.set(spec.tier, role);
    }
    const rows = rankRows(guildId);
    const wanted = new Map(rows.map((row, index) =>
        [row.user_id, rankTiers(index)]));
    for (const [userId, tiers] of wanted) {
        const member = await guild.members
            .fetch({ user: userId, force: true }).catch(() => null);
        if (!member) {
            console.error('[RANK] membro', userId,
                'não encontrado; cargos não sincronizados.');
            continue;
        }
        for (const spec of RANK_ROLES) {
            const role = roles.get(spec.tier);
            if (!role) continue;
            const has = member.roles.cache.has(role.id);
            if (tiers.includes(spec.tier) && !has) {
                try {
                    await member.roles.add(role,
                        'Rank de call do Gael');
                    console.log('[RANK] atribuído:', spec.name, 'para',
                        member.user?.username ?? userId);
                } catch (error) {
                    console.error('[RANK] falha ao atribuir', spec.name,
                        'para', member.user?.username ?? userId + ':',
                        error.message);
                }
            } else if (!tiers.includes(spec.tier) && has) {
                try {
                    await member.roles.remove(role,
                        'Rank de call do Gael');
                    console.log('[RANK] removido:', spec.name, 'de',
                        member.user?.username ?? userId);
                } catch (error) {
                    console.error('[RANK] falha ao remover', spec.name,
                        'de', member.user?.username ?? userId + ':',
                        error.message);
                }
            }
        }
    }
    // Quem saiu do top 10 perde os cargos de rank.
    for (const spec of RANK_ROLES) {
        const role = roles.get(spec.tier);
        if (!role) continue;
        for (const member of role.members.values()) {
            if (!(wanted.get(member.id) ?? []).includes(spec.tier)) {
                try {
                    await member.roles.remove(role,
                        'Rank de call do Gael');
                    console.log('[RANK] removido:', spec.name, 'de',
                        member.user?.username ?? member.id,
                        '(fora da faixa do cargo)');
                } catch (error) {
                    console.error('[RANK] falha ao remover', spec.name,
                        'de', member.user?.username ?? member.id + ':',
                        error.message);
                }
            }
        }
    }
}

async function updateRankBoards(client) {
    for (const guildId of client.guilds?.cache?.keys() ?? []) {
        if (autoEnabled(guildId)) {
            await syncRankRoles(client, guildId).catch(error =>
                console.error('[RANK]', error.message));
        }
    }
    const boards = db.prepare('SELECT * FROM rank_boards').all();
    for (const board of boards) {
        try {
            const channel = await client.channels.fetch(board.channel_id);
            const message = await channel.messages.fetch(board.message_id);
            await message.edit({
                embeds: [await rankEmbed(client, board.guild_id)],
                allowedMentions: { parse: [] }
            });
        } catch (error) {
            if ([10003, 10008].includes(error.code)) {
                db.prepare('DELETE FROM rank_boards WHERE guild_id = ?')
                    .run(board.guild_id);
            } else {
                console.error('[RANK]', error.message);
            }
        }
    }
}

function registerCommands(client) {
    client.once('clientReady', () => {
        // Sincroniza cargos de rank já ao ligar (cria Emblemático e
        // atribui ao 2º colocado sem esperar o primeiro minuto).
        updateRankBoards(client).catch(error =>
            console.error('[RANK]', error.message));
        const timer = setInterval(() => {
            updateRankBoards(client).catch(error =>
                console.error('[RANK]', error.message));
        }, 60 * 1000);
        timer.unref?.();
    });
    client.on('interactionCreate', async i => {
        if (i.isButton() && i.inGuild()) {
            if (await music.handleButton(i).catch(() => false)) return;
        }
        if (i.isStringSelectMenu() && i.inGuild()) {
            if (await music.handleSelect(i).catch(() => false)) return;
        }
        if (i.isModalSubmit() && i.inGuild()) {
            if (await music.handleModal(i).catch(() => false)) return;
        }
        if (!i.isChatInputCommand() || !i.inGuild()) return;

        const guild = i.guildId;
        const user = i.user.id;

        try {
            switch (i.commandName) {
                case 'hub':
                case 'painel': {
                    // Activity (Gael Hub Music) DESATIVADA a pedido do
                    // Yuri em 2026-12-20: painel é no chat mesmo.
                    // Reativar só quando ele pedir para habilitar.
                    return music.openDashboard(i).catch(() => {});
                }

                case 'tocar': {
                    const voiceChannel = i.member.voice?.channel;
                    if (!voiceChannel) {
                        return i.reply({
                            content: 'Entra numa call primeiro, aí eu toco lá.',
                            ephemeral: true
                        });
                    }
                    await i.deferReply();
                    try {
                        const { track, position } = await music.enqueue(
                            i.guild, voiceChannel, i.channel,
                            i.options.getString('musica'), user);
                        if (position === 0) {
                            return i.editReply(music.nowPlayingEmbed(guild)
                                ?? `🎵 Tocando **${track.title}**`);
                        }
                        return i.editReply(
                            `➕ **${track.title}** (${music.formatDuration(track.duration)}) entrou na fila na posição ${position}.`);
                    } catch (error) {
                        return i.editReply(
                            `Não consegui achar/tocar isso: ${error.message}`);
                    }
                }

                case 'fila': {
                    const queue = music.getQueue(guild);
                    if (!queue.current && !queue.tracks.length) {
                        return i.reply('A fila está vazia. Usa `/tocar` pra começar.');
                    }
                    const lines = [];
                    if (queue.current) {
                        lines.push(`🎵 **Agora:** ${queue.current.title} (${music.formatDuration(queue.current.duration)})`);
                    }
                    queue.tracks.slice(0, 15).forEach((track, index) => {
                        lines.push(`${index + 1}. ${track.title} (${music.formatDuration(track.duration)})`);
                    });
                    return i.reply(lines.join('\n'));
                }

                case 'pular':
                    return i.reply(music.skip(guild)
                        ? '⏭ Pulando...' : 'Não tem nada tocando.');

                case 'pausar': {
                    const queue = music.getQueue(guild);
                    if (!queue.current) return i.reply('Não tem nada tocando.');
                    if (queue.paused) {
                        music.resume(guild);
                        return i.reply('▶ Continuando.');
                    }
                    music.pause(guild);
                    return i.reply('⏸ Pausado.');
                }

                case 'parar':
                    music.stop(guild);
                    return i.reply('⏹ Parado. Saí da call.');

                case 'volume': {
                    const level = music.setVolume(
                        guild, i.options.getInteger('nivel'));
                    return i.reply(`🔊 Volume em ${level}%.`);
                }

                case 'ping':
                    return i.reply(`🏓 ${client.ws.ping}ms`);

                case 'participar':
                    db.transaction(() => {
                        db.prepare(`
                            INSERT OR IGNORE INTO voice_optin
                            VALUES (?, ?)
                        `).run(guild, user);
                        db.prepare(`
                            DELETE FROM voice_optout
                            WHERE guild_id = ? AND user_id = ?
                        `).run(guild, user);
                    })();

                    return i.reply({
                        content: 'Você entrou no ranking. Seu tempo em canais autorizados será contabilizado após entrar em uma call.',
                        ephemeral: true
                    });

                case 'sairranking':
                    db.transaction(() => {
                        db.prepare(`
                            DELETE FROM voice_optin
                            WHERE guild_id = ? AND user_id = ?
                        `).run(guild, user);

                        db.prepare(`
                            DELETE FROM voice_stats
                            WHERE guild_id = ? AND user_id = ?
                        `).run(guild, user);

                        db.prepare(`
                            INSERT OR IGNORE INTO voice_optout
                            VALUES (?, ?)
                        `).run(guild, user);
                    })();

                    return i.reply({
                        content: 'Participação encerrada e estatísticas apagadas.',
                        ephemeral: true
                    });

                case 'configvoz': {
                    if (!i.memberPermissions.has(
                        PermissionFlagsBits.ManageGuild
                    )) {
                        return i.reply({
                            content: 'Sem permissão.',
                            ephemeral: true
                        });
                    }

                    const channel = i.options.getChannel('canal');

                    if (!channel.permissionsFor(i.guild.roles.everyone)
                        ?.has(PermissionFlagsBits.ViewChannel)) {
                        return i.reply({
                            content: 'Selecione um canal público.',
                            ephemeral: true
                        });
                    }

                    db.prepare(`
                        INSERT OR IGNORE INTO allowed_channels
                        VALUES (?, ?)
                    `).run(guild, channel.id);

                    return i.reply(
                        `Canal ${channel} habilitado para o ranking voluntário.`
                    );
                }

                case 'perfil': {
                    // Gerar o GIF leva mais de 3s na hospedagem:
                    // adia a resposta para o Discord não desistir.
                    await i.deferReply();
                    const target = i.options.getUser('usuario') ?? i.user;
                    const member = await i.guild.members
                        .fetch(target.id).catch(() => null);
                    const totals = new Map(db.prepare(`
                        SELECT user_id, total_seconds FROM voice_stats
                        WHERE guild_id = ?
                    `).all(guild).map(r => [r.user_id, r.total_seconds]));
                    for (const [userId, seconds] of liveSeconds(guild)) {
                        totals.set(userId, (totals.get(userId) ?? 0) + seconds);
                    }
                    const sorted = [...totals.entries()]
                        .filter(([, seconds]) => seconds > 0)
                        .sort((a, b) => b[1] - a[1]);
                    const position = sorted.findIndex(([id]) => id === target.id);
                    const days = db.prepare(`
                        SELECT day FROM voice_daily
                        WHERE guild_id = ? AND user_id = ? AND seconds > 0
                    `).all(guild, target.id).map(r => r.day);
                    const card = await renderRankCardGif({
                        userId: target.id,
                        displayName: member?.displayName ?? target.username,
                        avatarUrl: target.displayAvatarURL({ size: 256, extension: 'png' }),
                        seconds: totals.get(target.id) ?? 0,
                        rank: position >= 0 ? position + 1 : sorted.length + 1,
                        totalRanked: Math.max(sorted.length, 1),
                        streak: streakFromDays(days, todaySaoPaulo())
                    });
                    return i.editReply({
                        files: [new AttachmentBuilder(card, { name: 'gael-rank.gif' })],
                        allowedMentions: { parse: [] }
                    });
                }

                case 'rank': {
                    const message = await i.reply({
                        embeds: [await rankEmbed(client, guild)],
                        allowedMentions: { parse: [] },
                        fetchReply: true
                    });
                    db.prepare(`
                        INSERT INTO rank_boards (guild_id, channel_id, message_id)
                        VALUES (?, ?, ?)
                        ON CONFLICT(guild_id) DO UPDATE SET
                            channel_id = excluded.channel_id,
                            message_id = excluded.message_id
                    `).run(guild, message.channelId, message.id);
                    return;
                }

                case 'rankauto': {
                    if (!i.memberPermissions.has(
                        PermissionFlagsBits.Administrator
                    )) {
                        return i.reply({
                            content: 'Só um administrador pode confirmar isso.',
                            ephemeral: true
                        });
                    }
                    const disable = i.options.getBoolean('desativar') ?? false;
                    db.prepare(`
                        INSERT INTO voice_settings
                            (guild_id, auto_enabled, authorized_by, authorized_at)
                        VALUES (?, ?, ?, ?)
                        ON CONFLICT(guild_id) DO UPDATE SET
                            auto_enabled = excluded.auto_enabled,
                            authorized_by = excluded.authorized_by,
                            authorized_at = excluded.authorized_at
                    `).run(guild, disable ? 0 : 1, user, Date.now());
                    syncSessions(client);
                    return i.reply(disable
                        ? '🔴 Ranking automático desativado. Voltou ao modo voluntário (/participar).'
                        : '✅ Ranking automático ativado. O Gael já detecta todo mundo em call, sem precisar de /participar.');
                }

                case 'auditinfo': {
                    const settings = settingsFor(guild);
                    const active = activeCategories(settings);
                    const lines = [
                        '**O que o Gael registra neste servidor**',
                        ''
                    ];
                    if (active.length) {
                        for (const key of active) {
                            lines.push(
                                `• **${CATEGORIES[key].label}** — ${CATEGORIES[key].description}`
                            );
                        }
                        lines.push(
                            '',
                            `Os registros ficam num canal administrativo restrito deste servidor por ${settings.retention_days ?? 30} dias e depois são apagados automaticamente.`
                        );
                    } else {
                        lines.push(
                            'Nenhuma categoria de auditoria está ativa neste servidor no momento.'
                        );
                    }
                    lines.push(
                        '',
                        'O conteúdo das mensagens nunca é arquivado, DMs nunca são registradas e não há gravação de áudio. '
                        + (autoEnabled(guild)
                            ? 'O ranking de voz é automático neste servidor (tempo em call); use /sairranking para sair e apagar suas estatísticas.'
                            : 'O ranking de voz só conta participantes voluntários (/participar) em canais autorizados; use /sairranking para sair e apagar suas estatísticas.')
                    );
                    return i.reply({
                        content: lines.join('\n'),
                        ephemeral: true
                    });
                }
            }
        } catch (error) {
            console.error(error.message);

            if (i.deferred && !i.replied) {
                await i.editReply('Ocorreu um erro.').catch(() => {});
            } else if (!i.replied) {
                await i.reply({
                    content: 'Ocorreu um erro.',
                    ephemeral: true
                }).catch(() => {});
            }
        }
    });
}

module.exports = {
    commands,
    registerCommands,
    rankRows,
    rankEmbed,
    updateRankBoards
};