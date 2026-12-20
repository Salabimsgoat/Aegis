const {
    SlashCommandBuilder,
    EmbedBuilder,
    PermissionFlagsBits,
    MessageFlags,
    ChannelType
} = require('discord.js');

const db = require('./database');

const COLOR = '#7954C4';

const linkCommands = [
    new SlashCommandBuilder()
        .setName('config')
        .setDescription('Configurar auditoria e relatórios do Gael')
        .setDefaultMemberPermissions(
            PermissionFlagsBits.Administrator
        )
        .addChannelOption(option =>
            option.setName('canal')
                .setDescription('Canal administrativo local')
                .addChannelTypes(ChannelType.GuildText)
                .setRequired(true)
        )
        .addBooleanOption(option =>
            option.setName('voz')
                .setDescription('Eventos de voz dos participantes voluntários')
                .setRequired(true)
        )
        .addBooleanOption(option =>
            option.setName('moderacao')
                .setDescription('Registros administrativos de moderação')
                .setRequired(true)
        )
        .addBooleanOption(option =>
            option.setName('confirmar')
                .setDescription('Confirmar a autorização dos módulos selecionados')
                .setRequired(true)
        ),

    new SlashCommandBuilder()
        .setName('status')
        .setDescription('Consultar o estado da integração'),

    new SlashCommandBuilder()
        .setName('desativar')
        .setDescription('Desativar auditoria e relatórios externos')
        .setDefaultMemberPermissions(
            PermissionFlagsBits.Administrator
        ),

    new SlashCommandBuilder()
        .setName('teste')
        .setDescription('Testar o canal administrativo')
        .setDefaultMemberPermissions(
            PermissionFlagsBits.Administrator
        )
];

function registerLink(client) {
    client.on('interactionCreate', async i => {
        if (!i.isChatInputCommand()) return;

        if (!linkCommands.some(c => c.name === i.commandName)) {
            return;
        }

        if (
            !i.inGuild() ||
            i.guildId !== process.env.SOURCE_GUILD_ID
        ) {
            return i.reply({
                content: 'Servidor inválido.',
                flags: MessageFlags.Ephemeral
            });
        }

        const guildId = i.guildId;
        const isOwner = i.user.id === i.guild.ownerId;

        const isAdmin = i.memberPermissions?.has(
            PermissionFlagsBits.Administrator
        );

        const getAudit = () => db.prepare(`
            SELECT * FROM audit_settings
            WHERE guild_id = ?
        `).get(guildId);

        const getLink = () => db.prepare(`
            SELECT * FROM log_links
            WHERE guild_id = ?
        `).get(guildId);

        const deny = () => i.reply({
            content: 'Operação não autorizada.',
            flags: MessageFlags.Ephemeral
        });

        try {
            switch (i.commandName) {

                case 'config': {
                    if (!isOwner) return deny();

                    const channel = i.options.getChannel('canal');
                    const voice = i.options.getBoolean('voz');
                    const moderation = i.options.getBoolean('moderacao');
                    const confirmed = i.options.getBoolean('confirmar');

                    if (!confirmed) {
                        return i.reply({
                            content: 'Configuração cancelada.',
                            flags: MessageFlags.Ephemeral
                        });
                    }

                    if (
                        channel.guild.id !== guildId ||
                        channel.permissionsFor(i.guild.roles.everyone)
                            ?.has(PermissionFlagsBits.ViewChannel)
                    ) {
                        return i.reply({
                            content: 'Selecione um canal administrativo restrito deste servidor.',
                            flags: MessageFlags.Ephemeral
                        });
                    }

                    const permissions = channel.permissionsFor(
                        client.user
                    );

                    if (!permissions?.has([
                        PermissionFlagsBits.ViewChannel,
                        PermissionFlagsBits.SendMessages,
                        PermissionFlagsBits.EmbedLinks
                    ])) {
                        return i.reply({
                            content: 'O Gael não possui as permissões necessárias no canal.',
                            flags: MessageFlags.Ephemeral
                        });
                    }

                    const embed = new EmbedBuilder()
                        .setColor(COLOR)
                        .setTitle('Gael • Auditoria configurada')
                        .setDescription(
                            'Auditoria administrativa autorizada pelo proprietário.'
                        )
                        .addFields(
                            {
                                name: 'Canal',
                                value: `${channel}`
                            },
                            {
                                name: 'Eventos de voz',
                                value: voice
                                    ? '🟢 Participação voluntária'
                                    : '🔴 Desativado'
                            },
                            {
                                name: 'Moderação',
                                value: moderation
                                    ? '🟢 Ativada'
                                    : '🔴 Desativada'
                            },
                            {
                                name: 'Compartilhamento',
                                value: 'Registros individuais permanecem neste servidor.'
                            },
                            {
                                name: 'Privacidade',
                                value: 'Sem gravação de áudio ou cópia de conversas.'
                            }
                        )
                        .setTimestamp()
                        .setFooter({
                            text: 'Gael • Auditoria'
                        });

                    await channel.send({
                        embeds: [embed],
                        allowedMentions: { parse: [] }
                    });

                    db.prepare(`
                        INSERT INTO audit_settings (
                            guild_id,
                            channel_id,
                            voice_enabled,
                            moderation_enabled,
                            authorized_by,
                            authorized_at,
                            enabled
                        )
                        VALUES (?, ?, ?, ?, ?, ?, 1)
                        ON CONFLICT(guild_id) DO UPDATE SET
                            channel_id = excluded.channel_id,
                            voice_enabled = excluded.voice_enabled,
                            moderation_enabled = excluded.moderation_enabled,
                            authorized_by = excluded.authorized_by,
                            authorized_at = excluded.authorized_at,
                            enabled = 1
                    `).run(
                        guildId,
                        channel.id,
                        Number(voice),
                        Number(moderation),
                        i.user.id,
                        Date.now()
                    );

                    return i.reply({
                        embeds: [embed]
                    });
                }

                case 'status': {
                    if (!isAdmin && !isOwner) return deny();

                    const audit = getAudit();
                    const link = getLink();

                    const embed = new EmbedBuilder()
                        .setColor(COLOR)
                        .setTitle('Gael • Status do sistema')
                        .addFields(
                            {
                                name: 'Sistema',
                                value: '🟢 Online'
                            },
                            {
                                name: 'Auditoria local',
                                value: audit?.enabled
                                    ? '🟢 Autorizada'
                                    : '🔴 Desativada'
                            },
                            {
                                name: 'Relatórios agregados externos',
                                value: link?.enabled
                                    ? '🟢 Autorizados'
                                    : '🔴 Desativados'
                            },
                            {
                                name: 'Latência',
                                value: `${client.ws.ping}ms`
                            }
                        )
                        .setTimestamp();

                    return i.reply({
                        embeds: [embed],
                        flags: MessageFlags.Ephemeral
                    });
                }

                case 'desativar': {
                    if (!isOwner && !isAdmin) return deny();

                    db.transaction(() => {
                        db.prepare(`
                            UPDATE audit_settings
                            SET enabled = 0
                            WHERE guild_id = ?
                        `).run(guildId);

                        db.prepare(`
                            UPDATE log_links
                            SET enabled = 0
                            WHERE guild_id = ?
                        `).run(guildId);
                    })();

                    return i.reply({
                        content: '🔴 Auditoria e relatórios externos desativados.'
                    });
                }

                case 'teste': {
                    if (!isOwner && !isAdmin) return deny();

                    const audit = getAudit();

                    if (!audit?.enabled) {
                        return i.reply({
                            content: 'Auditoria não autorizada.',
                            flags: MessageFlags.Ephemeral
                        });
                    }

                    const channel = await client.channels.fetch(
                        audit.channel_id
                    );

                    if (
                        !channel?.isTextBased() ||
                        channel.guild?.id !== guildId ||
                        channel.permissionsFor(i.guild.roles.everyone)
                            ?.has(PermissionFlagsBits.ViewChannel)
                    ) {
                        throw new Error('Canal indisponível ou público.');
                    }

                    const embed = new EmbedBuilder()
                        .setColor(COLOR)
                        .setTitle('Gael • Teste de auditoria')
                        .setDescription(
                            '🟢 Canal administrativo operacional.'
                        )
                        .setTimestamp();

                    await channel.send({
                        embeds: [embed]
                    });

                    return i.reply({
                        content: '✅ Teste entregue com sucesso.',
                        flags: MessageFlags.Ephemeral
                    });
                }
            }

        } catch (error) {
            console.error('[LINK]', error.message);

            const response = {
                content: 'Erro durante a operação.',
                flags: MessageFlags.Ephemeral
            };

            if (i.replied || i.deferred) {
                await i.followUp(response).catch(() => {});
            } else {
                await i.reply(response).catch(() => {});
            }
        }
    });
}

module.exports = {
    linkCommands,
    registerLink
};