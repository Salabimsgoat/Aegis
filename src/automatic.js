const { EmbedBuilder } = require('discord.js');
const db = require('./database');

const INTERVAL = 15 * 60 * 1000;

let timer = null;
let running = false;

function formatTime(seconds) {
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);

    return `${h}h ${m}min`;
}

async function sendReports(client) {
    if (running) return;

    running = true;

    try {
        const links = db.prepare(`
            SELECT guild_id, destination_id
            FROM log_links
            WHERE enabled = 1
        `).all();

        if (!links.length) {
            console.log('[REPORT] Nenhuma integração autorizada.');
            return;
        }

        for (const link of links) {
            try {
                const guild = client.guilds.cache.get(
                    link.guild_id
                );

                if (!guild) {
                    console.log('[REPORT] Servidor indisponível.');
                    continue;
                }

                const stats = db.prepare(`
                    SELECT
                        COUNT(*) AS participants,
                        COALESCE(
                            SUM(v.total_seconds), 0
                        ) AS seconds
                    FROM voice_optin o
                    LEFT JOIN voice_stats v
                        ON v.guild_id = o.guild_id
                        AND v.user_id = o.user_id
                    WHERE o.guild_id = ?
                `).get(guild.id);

                if (stats.participants < 5) {
                    console.log(
                        '[REPORT] Participação insuficiente para relatório agregado.'
                    );
                    continue;
                }

                const channel = await client.channels.fetch(
                    link.destination_id
                );

                if (
                    !channel?.isTextBased() ||
                    !channel.guild ||
                    channel.guild.id === guild.id
                ) {
                    console.log('[REPORT] Destino inválido.');
                    continue;
                }

                const authorized = db.prepare(`
                    SELECT enabled FROM log_links
                    WHERE guild_id = ?
                    AND destination_id = ?
                `).get(guild.id, channel.id);

                if (!authorized?.enabled) continue;

                const embed = new EmbedBuilder()
                    .setColor('#7954C4')
                    .setTitle('Gael • Relatório de atividade')
                    .setDescription(
                        'Estatísticas agregadas de participação voluntária.'
                    )
                    .addFields(
                        {
                            name: 'Servidor',
                            value: guild.name
                        },
                        {
                            name: 'Participantes voluntários',
                            value: String(stats.participants),
                            inline: true
                        },
                        {
                            name: 'Tempo acumulado',
                            value: formatTime(stats.seconds),
                            inline: true
                        },
                        {
                            name: 'Sistema',
                            value: '🟢 Operacional',
                            inline: true
                        }
                    )
                    .setTimestamp()
                    .setFooter({
                        text: 'Gael • Central de relatórios'
                    });

                await channel.send({
                    embeds: [embed],
                    allowedMentions: { parse: [] }
                });

                console.log('[OK] Relatório entregue.');

            } catch (error) {
                console.error('[REPORT]', error.message);
            }
        }

    } catch (error) {
        console.error('[AUTOMATIC]', error.message);
    } finally {
        running = false;
    }
}

function startAutomatic(client) {
    if (timer) return;

    sendReports(client).catch(console.error);

    timer = setInterval(() => {
        sendReports(client).catch(console.error);
    }, INTERVAL);

    console.log('[OK] Relatórios automáticos iniciados.');
}

function stopAutomatic() {
    if (timer) clearInterval(timer);

    timer = null;
}

module.exports = {
    startAutomatic,
    stopAutomatic
};