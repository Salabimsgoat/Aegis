const {
    SlashCommandBuilder,
    EmbedBuilder,
    PermissionFlagsBits,
    ChannelType
} = require('discord.js');

const db = require('./database');
const { CATEGORIES, settingsFor, activeCategories } = require('./audit/core');

const commands = [
    new SlashCommandBuilder()
        .setName('ping')
        .setDescription('Ver latência do Gael'),

    new SlashCommandBuilder()
        .setName('rank')
        .setDescription('Ranking de atividade em voz'),

    new SlashCommandBuilder()
        .setName('perfil')
        .setDescription('Veja suas horas em call'),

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
        .setName('auditinfo')
        .setDescription('Informações sobre a coleta de atividade')
];

function formatTime(seconds) {
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    return `${h}h ${m}min`;
}

function registerCommands(client) {
    client.on('interactionCreate', async i => {
        if (!i.isChatInputCommand() || !i.inGuild()) return;

        const guild = i.guildId;
        const user = i.user.id;

        try {
            switch (i.commandName) {
                case 'ping':
                    return i.reply(`🏓 ${client.ws.ping}ms`);

                case 'participar':
                    db.prepare(`
                        INSERT OR IGNORE INTO voice_optin
                        VALUES (?, ?)
                    `).run(guild, user);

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
                    const stats = db.prepare(`
                        SELECT total_seconds FROM voice_stats
                        WHERE guild_id = ? AND user_id = ?
                    `).get(guild, user);

                    const embed = new EmbedBuilder()
                        .setColor('#7954C4')
                        .setTitle('Gael • Seu perfil')
                        .setThumbnail(i.user.displayAvatarURL())
                        .addFields({
                            name: 'Tempo em voz',
                            value: formatTime(stats?.total_seconds || 0)
                        });

                    return i.reply({
                        embeds: [embed],
                        ephemeral: true
                    });
                }

                case 'rank': {
                    const rows = db.prepare(`
                        SELECT s.user_id, s.total_seconds
                        FROM voice_stats s
                        JOIN voice_optin o
                        ON s.guild_id = o.guild_id
                        AND s.user_id = o.user_id
                        WHERE s.guild_id = ?
                        ORDER BY s.total_seconds DESC
                        LIMIT 10
                    `).all(guild);

                    const text = rows.map((r, index) =>
                        `**${index + 1}º** <@${r.user_id}> — ${formatTime(r.total_seconds)}`
                    ).join('\n');

                    const embed = new EmbedBuilder()
                        .setColor('#7954C4')
                        .setTitle('🏆 Gael • Ranking de voz')
                        .setDescription(text || 'Ainda não há estatísticas.')
                        .setFooter({ text: 'Gael • Activity Ranking' });

                    return i.reply({
                        embeds: [embed],
                        allowedMentions: { parse: [] }
                    });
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
                        + 'O ranking de voz só conta participantes voluntários (/participar) em canais autorizados; use /sairranking para sair e apagar suas estatísticas.'
                    );
                    return i.reply({
                        content: lines.join('\n'),
                        ephemeral: true
                    });
                }
            }
        } catch (error) {
            console.error(error.message);

            if (!i.replied && !i.deferred) {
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
    registerCommands
};