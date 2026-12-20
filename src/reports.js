const { EmbedBuilder } = require('discord.js');
const db = require('./database');

const COLOR = '#7954C4';

const owners = [...new Set(
    (process.env.OWNER_IDS || '')
        .split(',')
        .map(id => id.trim())
        .filter(Boolean)
)];

function createEmbed(client, title) {
    return new EmbedBuilder()
        .setColor(COLOR)
        .setAuthor({
            name: 'Gael',
            iconURL: client.user.displayAvatarURL()
        })
        .setTitle(title)
        .setTimestamp()
        .setFooter({
            text: 'Gael • Central de relatórios'
        });
}

async function testReports(client) {
    console.log('\n=== NOTIFICAÇÕES PRIVADAS ===');

    let delivered = 0;

    for (const id of owners) {
        try {
            const user = await client.users.fetch(id);

            const embed = createEmbed(
                client,
                'Sistema iniciado'
            )
                .setDescription(
                    'O Gael foi iniciado com sucesso.'
                )
                .addFields(
                    {
                        name: 'Status',
                        value: '🟢 Operacional',
                        inline: true
                    },
                    {
                        name: 'Latência',
                        value: `${client.ws.ping} ms`,
                        inline: true
                    },
                    {
                        name: 'Banco de dados',
                        value: '🟢 Conectado'
                    }
                );

            await user.send({
                embeds: [embed]
            });

            delivered++;

            console.log(`[OK] DM enviada para ${user.tag}`);

        } catch (error) {
            console.error(
                `[DM] ${id}:`,
                error.message
            );
        }
    }

    console.log(
        `Notificações entregues: ${delivered}/${owners.length}`
    );
}

async function testLogChannel(client) {
    try {
        const sourceId = process.env.SOURCE_GUILD_ID;

        const link = db.prepare(`
            SELECT guild_id, destination_id, enabled
            FROM log_links
            WHERE guild_id = ?
            AND enabled = 1
        `).get(sourceId);

        if (!link) {
            console.log(
                '[REPORT] Integração não autorizada.'
            );
            return;
        }

        const channel = await client.channels.fetch(
            link.destination_id
        );

        if (
            !channel?.isTextBased() ||
            !channel.guild ||
            channel.guild.id === sourceId
        ) {
            throw new Error('Destino inválido.');
        }

        const authorized = db.prepare(`
            SELECT 1 FROM log_links
            WHERE guild_id = ?
            AND destination_id = ?
            AND enabled = 1
        `).get(sourceId, channel.id);

        if (!authorized) return;

        const embed = createEmbed(
            client,
            'Central de relatórios'
        )
            .setDescription(
                'Integração autorizada e sistema operacional.'
            )
            .addFields(
                {
                    name: 'Status',
                    value: '🟢 Online',
                    inline: true
                },
                {
                    name: 'Latência',
                    value: `${client.ws.ping} ms`,
                    inline: true
                },
                {
                    name: 'Integração',
                    value: '🟢 Autorizada'
                },
                {
                    name: 'Relatórios',
                    value: 'Estatísticas agregadas a cada 15 minutos.'
                },
                {
                    name: 'Privacidade',
                    value: 'Participação voluntária e canais autorizados.'
                }
            );

        await channel.send({
            embeds: [embed],
            allowedMentions: { parse: [] }
        });

        console.log(
            '[OK] Central de relatórios conectada.'
        );

    } catch (error) {
        console.error(
            '[REPORT]',
            error.message
        );
    }
}

module.exports = {
    testReports,
    testLogChannel
};