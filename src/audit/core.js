// Núcleo comum da auditoria: configuração por categoria, registro com
// retenção limitada e identificação de executor somente via Audit Logs.
// Os logs do Gael vão direto para o canal do servidor privado (Aegis);
// no canal de log do servidor de origem ele só posta o
// "✅ Gael configurado e online" do /config.
const { EmbedBuilder, PermissionFlagsBits } = require('discord.js');
const db = require('../database');

const COLOR = '#7954C4';
const DAY_MS = 24 * 60 * 60 * 1000;

const CATEGORIES = {
    members: {
        column: 'members_enabled',
        label: 'Membros',
        description: 'Entrada, saída, apelido, cargos, expulsão, banimento e timeout'
    },
    messages: {
        column: 'messages_enabled',
        label: 'Mensagens',
        description: 'Edição, exclusão e limpeza em massa (sem conteúdo)'
    },
    channels: {
        column: 'channels_enabled',
        label: 'Canais',
        description: 'Criação, exclusão, nome, categoria e permissões'
    },
    roles: {
        column: 'roles_enabled',
        label: 'Cargos',
        description: 'Criação, exclusão, nome, cor e permissões'
    },
    voice: {
        column: 'voice_enabled',
        label: 'Voz',
        description: 'Entrada, saída e troca de canal de participantes voluntários'
    }
};

const getSettings = db.prepare(`
    SELECT * FROM audit_settings WHERE guild_id = ?
`);

function settingsFor(guildId) {
    if (!guildId) return null;
    // Logs individuais só do servidor de origem configurado.
    if (
        process.env.SOURCE_GUILD_ID &&
        guildId !== process.env.SOURCE_GUILD_ID
    ) {
        return null;
    }
    return getSettings.get(guildId) ?? null;
}

function isCategoryEnabled(guildId, category) {
    const settings = settingsFor(guildId);
    if (!settings?.enabled) return null;
    const column = CATEGORIES[category]?.column;
    if (!column || !settings[column]) return null;
    return settings;
}

function activeCategories(settings) {
    if (!settings?.enabled) return [];
    return Object.entries(CATEGORIES)
        .filter(([, info]) => settings[info.column])
        .map(([key]) => key);
}

// Nunca persistir conteúdo de mensagem, mesmo se um módulo passar por
// engano: chaves de conteúdo são removidas dos metadados.
const FORBIDDEN_KEYS = new Set([
    'content', 'messagecontent', 'conteudo', 'conteúdo', 'text', 'texto'
]);

function sanitizeMetadata(value) {
    if (Array.isArray(value)) return value.map(sanitizeMetadata);
    if (value && typeof value === 'object') {
        const clean = {};
        for (const [key, item] of Object.entries(value)) {
            if (FORBIDDEN_KEYS.has(key.toLowerCase())) continue;
            clean[key] = sanitizeMetadata(item);
        }
        return clean;
    }
    return value;
}

const getLink = db.prepare(`
    SELECT destination_id FROM log_links
    WHERE guild_id = ? AND enabled = 1
`);

// Destino dos logs do Gael: canal do servidor privado autorizado no
// /config (log_links) ou DESTINATION_CHANNEL_ID. Nunca o canal de
// log do servidor de origem.
function auditDestinationId(guildId) {
    const link = getLink.get(guildId);
    return link?.destination_id
        || process.env.DESTINATION_CHANNEL_ID?.trim()
        || null;
}

const insertEvent = db.prepare(`
    INSERT INTO audit_events (
        guild_id, category, event, actor_id, target_id, channel_id,
        summary, metadata, created_at, expires_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`);

function truncate(value, limit = 1024) {
    const text = String(value ?? '—');
    return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

// Registra o evento (metadados, com expiração) e envia o embed ao canal
// administrativo restrito. Retorna false sem registrar nada se a
// categoria estiver desligada ou o servidor não for a origem autorizada.
async function recordEvent(client, {
    guild,
    category,
    event,
    title,
    summary,
    fields = [],
    actorId = null,
    targetId = null,
    channelId = null,
    metadata = null
}) {
    const settings = isCategoryEnabled(guild?.id, category);
    if (!settings) return false;

    const now = Date.now();
    const retentionDays = [7, 30, 90].includes(settings.retention_days)
        ? settings.retention_days
        : 30;

    insertEvent.run(
        guild.id,
        category,
        event,
        actorId,
        targetId,
        channelId,
        truncate(summary, 500),
        metadata ? JSON.stringify(sanitizeMetadata(metadata)) : null,
        now,
        now + retentionDays * DAY_MS
    );

    try {
        const destinationId = auditDestinationId(guild.id);
        if (!destinationId || destinationId === settings.channel_id) {
            console.error('[AUDIT] Sem canal de destino no servidor privado; log não postado na origem.');
            return true;
        }
        const channel = await client.channels.fetch(destinationId);
        if (
            !channel?.isTextBased() ||
            !channel.guild ||
            channel.guild.id === guild.id ||
            !channel.permissionsFor(client.user)?.has([
                PermissionFlagsBits.ViewChannel,
                PermissionFlagsBits.SendMessages,
                PermissionFlagsBits.EmbedLinks
            ])
        ) {
            console.error('[AUDIT] Canal de destino indisponível ou sem permissão.');
            return true;
        }

        const embed = new EmbedBuilder()
            .setColor(COLOR)
            .setTitle(truncate(title, 256))
            .setDescription(truncate(summary, 2000))
            .addFields(fields.slice(0, 20).map(field => ({
                name: truncate(field.name, 256),
                value: truncate(field.value),
                inline: Boolean(field.inline)
            })))
            .setTimestamp(now)
            .setFooter({
                text: `Gael • Auditoria • ${CATEGORIES[category].label} • retenção ${retentionDays} dias`
            });

        await channel.send({
            embeds: [embed],
            allowedMentions: { parse: [] }
        });
    } catch (error) {
        console.error('[AUDIT]', error.message);
    }
    return true;
}

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

// Identifica o responsável SOMENTE se os Audit Logs do Discord
// confirmarem (tipo + alvo + janela de tempo). Sem permissão
// ViewAuditLog, sem entrada correspondente ou com erro: retorna null e
// o log escreve "não confirmado". Nunca infere executor.
async function findExecutor(guild, types, targetId, eventAt = Date.now(), {
    delayMs = 1200,
    retryDelayMs = 2500
} = {}) {
    if (!guild?.fetchAuditLogs || !targetId) return null;
    const me = guild.members?.me;
    if (me && !me.permissions?.has(PermissionFlagsBits.ViewAuditLog)) {
        return null;
    }

    const typeList = Array.isArray(types) ? types : [types];

    for (const delay of [delayMs, retryDelayMs]) {
        if (delay > 0) await wait(delay);
        try {
            const logs = await guild.fetchAuditLogs({ limit: 10 });
            const entries = logs.entries
                ? [...logs.entries.values()]
                : [...logs.values()];
            const entry = entries.find(candidate => {
                const candidateTarget = candidate.targetId
                    ?? candidate.target?.id;
                return typeList.includes(candidate.action) &&
                    candidateTarget === targetId &&
                    candidate.createdTimestamp >= eventAt - 15000 &&
                    candidate.createdTimestamp <= Date.now() + 5000;
            });
            if (entry?.executor) {
                return {
                    id: entry.executor.id,
                    tag: entry.executor.tag ?? entry.executor.username ?? null,
                    reason: entry.reason ?? null,
                    action: entry.action
                };
            }
        } catch {
            return null;
        }
    }
    return null;
}

function executorField(executor) {
    return {
        name: 'Responsável',
        value: executor
            ? `<@${executor.id}>${executor.tag ? ` (${executor.tag})` : ''} — confirmado pelos Audit Logs`
            : 'Não confirmado pelos Audit Logs'
    };
}

function purgeExpiredEvents(now = Date.now()) {
    return db.prepare(`
        DELETE FROM audit_events WHERE expires_at <= ?
    `).run(now).changes;
}

let retentionTimer = null;

function startRetentionJob() {
    purgeExpiredEvents();
    retentionTimer = setInterval(() => {
        try {
            purgeExpiredEvents();
        } catch (error) {
            console.error('[AUDIT] Expurgo:', error.message);
        }
    }, 6 * 60 * 60 * 1000);
    retentionTimer.unref?.();
    return retentionTimer;
}

function stopRetentionJob() {
    if (retentionTimer) clearInterval(retentionTimer);
    retentionTimer = null;
}

module.exports = {
    CATEGORIES,
    settingsFor,
    isCategoryEnabled,
    activeCategories,
    sanitizeMetadata,
    recordEvent,
    auditDestinationId,
    findExecutor,
    executorField,
    purgeExpiredEvents,
    startRetentionJob,
    stopRetentionJob
};
