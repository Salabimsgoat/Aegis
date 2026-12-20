// Repasse do canal de logs: tudo que o bot de logs existente (ex.:
// Aurora) publica no canal de log restrito do servidor de origem é
// repassado, como está, para o canal do servidor privado (Aegis).
// Só funciona depois do /config do proprietário (auditoria +
// relatórios autorizados). Nada é gravado no banco: é só passagem.
const { AttachmentBuilder, EmbedBuilder } = require('discord.js');
const db = require('../database');

const MAX_FILE_BYTES = 24 * 1024 * 1024;
const MAX_FILES = 10;

let queue = Promise.resolve();

function relayEnabled(guildId) {
    const audit = db.prepare(`
        SELECT enabled, reports_enabled, channel_id
        FROM audit_settings WHERE guild_id = ?
    `).get(guildId);
    if (!audit?.enabled || !audit.reports_enabled) return null;
    const link = db.prepare(`
        SELECT destination_id FROM log_links
        WHERE guild_id = ? AND enabled = 1
    `).get(guildId);
    if (!link?.destination_id) return null;
    return { sourceChannelId: audit.channel_id, destinationId: link.destination_id };
}

async function buildFiles(message, fetchImpl = fetch) {
    const files = [];
    const skipped = [];
    for (const attachment of [...message.attachments.values()].slice(0, MAX_FILES)) {
        if (attachment.size > MAX_FILE_BYTES) {
            skipped.push(attachment.url);
            continue;
        }
        try {
            const response = await fetchImpl(attachment.url);
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const buffer = Buffer.from(await response.arrayBuffer());
            files.push(new AttachmentBuilder(buffer, {
                name: attachment.name || 'arquivo'
            }));
        } catch {
            skipped.push(attachment.url);
        }
    }
    return { files, skipped };
}

async function relayMessage(client, message, fetchImpl = fetch) {
    if (!message.guildId || message.guildId !== process.env.SOURCE_GUILD_ID) return false;
    if (message.author?.id === client.user?.id) return false;

    const config = relayEnabled(message.guildId);
    if (!config) return false;

    const sourceId = process.env.LOG_CHANNEL_ID?.trim() || config.sourceChannelId;
    if (message.channelId !== sourceId) return false;
    if (message.channelId === config.destinationId) return false;

    const destination = await client.channels.fetch(config.destinationId)
        .catch(() => null);
    if (!destination?.isTextBased()) return false;

    const { files, skipped } = await buildFiles(message, fetchImpl);
    const embeds = message.embeds.map(embed => EmbedBuilder.from(embed.data ?? embed));
    let content = message.content || '';
    if (skipped.length) {
        content = [content, ...skipped].filter(Boolean).join('\n');
    }
    if (!content && !embeds.length && !files.length) return false;

    await destination.send({
        content: content ? content.slice(0, 2000) : undefined,
        embeds: embeds.slice(0, 10),
        files,
        allowedMentions: { parse: [] }
    });
    return true;
}

function registerRelay(client) {
    client.on('messageCreate', message => {
        // Fila sequencial para preservar a ordem dos logs.
        queue = queue
            .then(() => relayMessage(client, message))
            .catch(error => console.error('[RELAY] Falha ao repassar log:', error.message));
    });
}

module.exports = { registerRelay, relayMessage, buildFiles };
