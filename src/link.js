const {
    SlashCommandBuilder,
    EmbedBuilder,
    PermissionFlagsBits,
    MessageFlags,
    ChannelType
} = require('discord.js');

const db = require('./database');
const { CATEGORIES, activeCategories } = require('./audit/core');

const COLOR = '#7954C4';

const booleanOption = (name, description) => option =>
    option.setName(name)
        .setDescription(description)
        .setRequired(true);

// /config é o único comando de autorização: só o dono do servidor de
// origem pode ativar/desativar categorias, retenção e relatórios.
const linkCommands = [
    new SlashCommandBuilder()
        .setName('config')
        .setDescription('Configurar auditoria e relatórios do Gael')
        .setDefaultMemberPermissions(
            PermissionFlagsBits.Administrator
        )
        .addChannelOption(option =>
            option.setName('canal')
                .setDescription('Canal administrativo restrito deste servidor')
                .addChannelTypes(ChannelType.GuildText)
                .setRequired(true)
        )
        .addBooleanOption(booleanOption(
            'membros',
            'Entrada, saída, apelido, cargos, expulsão, banimento e timeout'
        ))
        .addBooleanOption(booleanOption(
            'mensagens',
            'Edição, exclusão e limpeza em massa (sem conteúdo)'
        ))
        .addBooleanOption(booleanOption(
            'canais',
            'Criação, exclusão, nome, categoria e permissões de canais'
        ))
        .addBooleanOption(booleanOption(
            'cargos',
            'Criação, exclusão, nome, cor e permissões de cargos'
        ))
        .addBooleanOption(booleanOption(
            'voz',
            'Voz de participantes voluntários do ranking'
        ))
        .addBooleanOption(booleanOption(
            'relatorios',
            'Relatórios externos agregados para o servidor privado'
        ))
        .addIntegerOption(option =>
            option.setName('retencao')
                .setDescription('Retenção dos registros de auditoria (dias)')
                .addChoices(
                    { name: '7 dias', value: 7 },
                    { name: '30 dias', value: 30 },
                    { name: '90 dias', value: 90 }
                )
                .setRequired(true)
        )
        .addBooleanOption(booleanOption(
            'confirmar',
            'Confirmar a autorização dos módulos selecionados'
        )),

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

function categoriesField(selected) {
    return Object.entries(CATEGORIES).map(([key, info]) =>
        `${selected[key] ? '🟢' : '🔴'} **${info.label}** — ${info.description}`
    ).join('\n');
}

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
                    const selected = {
                        members: i.options.getBoolean('membros'),
                        messages: i.options.getBoolean('mensagens'),
                        channels: i.options.getBoolean('canais'),
                        roles: i.options.getBoolean('cargos'),
                        voice: i.options.getBoolean('voz')
                    };
                    const reportsRequested = i.options.getBoolean('relatorios');
                    const retentionDays = i.options.getInteger('retencao');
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

                    // Relatórios externos: destino vem da env
                    // DESTINATION_CHANNEL_ID (canal no servidor
                    // privado). Sem env ou com destino inválido, os
                    // relatórios NÃO ligam — e o embed avisa, sem fingir.
                    let reportsEnabled = false;
                    let reportsNote = '🔴 Desativados';
                    if (reportsRequested) {
                        const destinationId =
                            process.env.DESTINATION_CHANNEL_ID?.trim();
                        if (!destinationId) {
                            reportsNote = '🟡 Não ativados: falta configurar '
                                + 'DESTINATION_CHANNEL_ID na hospedagem '
                                + '(canal do servidor privado).';
                        } else {
                            const destination = await client.channels
                                .fetch(destinationId)
                                .catch(() => null);
                            const destinationPermissions = destination
                                ?.permissionsFor?.(client.user);
                            if (
                                !destination?.isTextBased() ||
                                !destination.guild ||
                                destination.guild.id === guildId ||
                                !destinationPermissions?.has([
                                    PermissionFlagsBits.ViewChannel,
                                    PermissionFlagsBits.SendMessages,
                                    PermissionFlagsBits.EmbedLinks
                                ])
                            ) {
                                reportsNote = '🟡 Não ativados: o canal de '
                                    + 'DESTINATION_CHANNEL_ID é inválido, '
                                    + 'fica neste servidor ou o Gael não '
                                    + 'tem permissão nele.';
                            } else {
                                reportsEnabled = true;
                                reportsNote = '🟢 Ativados (somente '
                                    + 'estatísticas agregadas)';
                            }
                        }
                    }

                    const embed = new EmbedBuilder()
                        .setColor(COLOR)
                        .setTitle('Gael • Auditoria configurada')
                        .setDescription(
                            'Auditoria administrativa autorizada pelo proprietário. '
                            + 'Os eventos abaixo serão registrados neste canal:'
                        )
                        .addFields(
                            {
                                name: 'Canal',
                                value: `${channel}`
                            },
                            {
                                name: 'Categorias registradas',
                                value: categoriesField(selected)
                            },
                            {
                                name: 'Retenção dos registros',
                                value: `${retentionDays} dias (expurgo automático)`
                            },
                            {
                                name: 'Relatórios externos agregados',
                                value: reportsNote
                            },
                            {
                                name: 'Compartilhamento',
                                value: 'Registros individuais permanecem neste servidor.'
                            },
                            {
                                name: 'Privacidade',
                                value: 'Sem conteúdo de mensagens, sem DMs, '
                                    + 'sem gravação de áudio. Responsáveis só '
                                    + 'são nomeados quando confirmados pelos '
                                    + 'Audit Logs do Discord. Membros podem '
                                    + 'consultar o que é registrado com /auditinfo.'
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

                    db.transaction(() => {
                        db.prepare(`
                            INSERT INTO audit_settings (
                                guild_id,
                                channel_id,
                                voice_enabled,
                                moderation_enabled,
                                members_enabled,
                                messages_enabled,
                                channels_enabled,
                                roles_enabled,
                                reports_enabled,
                                retention_days,
                                authorized_by,
                                authorized_at,
                                enabled
                            )
                            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
                            ON CONFLICT(guild_id) DO UPDATE SET
                                channel_id = excluded.channel_id,
                                voice_enabled = excluded.voice_enabled,
                                moderation_enabled = excluded.moderation_enabled,
                                members_enabled = excluded.members_enabled,
                                messages_enabled = excluded.messages_enabled,
                                channels_enabled = excluded.channels_enabled,
                                roles_enabled = excluded.roles_enabled,
                                reports_enabled = excluded.reports_enabled,
                                retention_days = excluded.retention_days,
                                authorized_by = excluded.authorized_by,
                                authorized_at = excluded.authorized_at,
                                enabled = 1
                        `).run(
                            guildId,
                            channel.id,
                            Number(selected.voice),
                            // Legado sincronizado: "moderacao" ≈ membros.
                            Number(selected.members),
                            Number(selected.members),
                            Number(selected.messages),
                            Number(selected.channels),
                            Number(selected.roles),
                            Number(reportsEnabled),
                            retentionDays,
                            i.user.id,
                            Date.now()
                        );

                        if (reportsEnabled) {
                            db.prepare(`
                                INSERT INTO log_links (
                                    guild_id, destination_id, enabled
                                ) VALUES (?, ?, 1)
                                ON CONFLICT(guild_id) DO UPDATE SET
                                    destination_id = excluded.destination_id,
                                    enabled = 1
                            `).run(
                                guildId,
                                process.env.DESTINATION_CHANNEL_ID.trim()
                            );
                        } else {
                            db.prepare(`
                                UPDATE log_links
                                SET enabled = 0
                                WHERE guild_id = ?
                            `).run(guildId);
                        }
                    })();

                    return i.reply({
                        embeds: [embed],
                        flags: MessageFlags.Ephemeral
                    });
                }

                case 'status': {
                    if (!isAdmin && !isOwner) return deny();

                    const audit = getAudit();
                    const link = getLink();
                    const active = activeCategories(audit);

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
                                name: 'Categorias ativas',
                                value: active.length
                                    ? active.map(key => CATEGORIES[key].label).join(', ')
                                    : '(nenhuma)'
                            },
                            {
                                name: 'Retenção',
                                value: audit
                                    ? `${audit.retention_days ?? 30} dias`
                                    : '—'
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
                            SET enabled = 0, reports_enabled = 0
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
