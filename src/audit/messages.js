// Auditoria de mensagens: edição, exclusão e limpeza em massa.
// NUNCA lê nem arquiva conteúdo (sem MessageContent intent) e nunca
// registra DMs. Só canal, autor quando o Discord entrega, horário e
// quantidade.
const { AuditLogEvent } = require('discord.js');
const {
    isCategoryEnabled,
    recordEvent,
    findExecutor,
    executorField
} = require('./core');

function eligible(message) {
    if (!message?.guild) return null; // DM nunca é registrada
    const settings = isCategoryEnabled(message.guild.id, 'messages');
    if (!settings) return null;
    if (message.author?.bot) return null;
    // O próprio canal de logs não gera log (evita ruído e loop).
    if (message.channelId === settings.channel_id) return null;
    return settings;
}

const authorLabel = message => message.author
    ? `<@${message.author.id}> (${message.author.tag ?? message.author.username})`
    : 'desconhecido (mensagem não cacheada)';

const channelLabel = message => message.channel
    ? `<#${message.channelId}>`
    : `canal ${message.channelId ?? 'desconhecido'}`;

async function handleMessageUpdate(client, oldMessage, newMessage) {
    const message = newMessage ?? oldMessage;
    if (!eligible(message)) return;
    // Atualizações só de embed/link não são edição do autor.
    if (
        oldMessage?.editedTimestamp &&
        newMessage?.editedTimestamp &&
        oldMessage.editedTimestamp === newMessage.editedTimestamp
    ) {
        return;
    }
    await recordEvent(client, {
        guild: message.guild,
        category: 'messages',
        event: 'message_edit',
        title: '✏️ Mensagem editada',
        summary: `Mensagem editada em ${channelLabel(message)} (conteúdo não arquivado).`,
        fields: [
            { name: 'Autor', value: authorLabel(message), inline: true },
            { name: 'Canal', value: channelLabel(message), inline: true },
            { name: 'ID da mensagem', value: message.id, inline: true }
        ],
        actorId: message.author?.id ?? null,
        targetId: message.id,
        channelId: message.channelId
    });
}

async function handleMessageDelete(client, message) {
    if (!eligible(message)) return;
    const eventAt = Date.now();
    const executor = await findExecutor(
        message.guild,
        AuditLogEvent.MessageDelete,
        message.author?.id ?? message.id,
        eventAt
    );
    await recordEvent(client, {
        guild: message.guild,
        category: 'messages',
        event: 'message_delete',
        title: '🗑️ Mensagem excluída',
        summary: `Mensagem excluída em ${channelLabel(message)} (conteúdo não arquivado).`,
        fields: [
            { name: 'Autor', value: authorLabel(message), inline: true },
            { name: 'Canal', value: channelLabel(message), inline: true },
            { name: 'ID da mensagem', value: message.id, inline: true },
            ...(message.createdTimestamp
                ? [{
                    name: 'Enviada em',
                    value: `<t:${Math.floor(message.createdTimestamp / 1000)}:f>`,
                    inline: true
                }]
                : []),
            executorField(executor)
        ],
        actorId: executor?.id ?? null,
        targetId: message.id,
        channelId: message.channelId
    });
}

async function handleMessageDeleteBulk(client, messages, channel) {
    const guild = channel?.guild;
    if (!guild) return;
    const settings = isCategoryEnabled(guild.id, 'messages');
    if (!settings || channel.id === settings.channel_id) return;
    const eventAt = Date.now();
    const list = messages ? [...messages.values()] : [];
    const knownAuthors = new Set(
        list.map(message => message.author?.id).filter(Boolean)
    );
    // No Audit Log, o alvo da limpeza em massa é o canal.
    const executor = await findExecutor(
        guild,
        AuditLogEvent.MessageBulkDelete,
        channel.id,
        eventAt
    );
    await recordEvent(client, {
        guild,
        category: 'messages',
        event: 'message_bulk_delete',
        title: '🧹 Limpeza de mensagens em massa',
        summary: `${list.length} mensagens excluídas em <#${channel.id}> (conteúdo não arquivado).`,
        fields: [
            { name: 'Canal', value: `<#${channel.id}>`, inline: true },
            { name: 'Quantidade', value: String(list.length), inline: true },
            {
                name: 'Autores conhecidos',
                value: knownAuthors.size
                    ? String(knownAuthors.size)
                    : 'desconhecido (mensagens não cacheadas)',
                inline: true
            },
            executorField(executor)
        ],
        actorId: executor?.id ?? null,
        targetId: channel.id,
        channelId: channel.id,
        metadata: { count: list.length }
    });
}

function registerMessagesAudit(client) {
    client.on('messageUpdate', (oldMessage, newMessage) => {
        handleMessageUpdate(client, oldMessage, newMessage)
            .catch(error => console.error('[AUDIT:messages]', error.message));
    });
    client.on('messageDelete', message => {
        handleMessageDelete(client, message)
            .catch(error => console.error('[AUDIT:messages]', error.message));
    });
    client.on('messageDeleteBulk', (messages, channel) => {
        handleMessageDeleteBulk(client, messages, channel)
            .catch(error => console.error('[AUDIT:messages]', error.message));
    });
}

module.exports = {
    registerMessagesAudit,
    handleMessageUpdate,
    handleMessageDelete,
    handleMessageDeleteBulk
};
