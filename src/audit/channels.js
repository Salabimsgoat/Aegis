// Auditoria de canais: criação/exclusão, nome, categoria e permissões.
const { AuditLogEvent, ChannelType } = require('discord.js');
const {
    isCategoryEnabled,
    recordEvent,
    findExecutor,
    executorField
} = require('./core');
const { channelChanges } = require('./diff');

const typeName = type =>
    Object.entries(ChannelType).find(([, value]) => value === type)?.[0]
    ?? String(type);

function overwriteLines(changes) {
    return changes.map(change => {
        const target = change.type === 1
            ? `<@${change.id}>`
            : `<@&${change.id}>`;
        const parts = [];
        if (change.created) parts.push('permissão específica criada');
        if (change.deleted) parts.push('permissão específica removida');
        if (change.addedAllow.length) {
            parts.push(`permitido +${change.addedAllow.join(', ')}`);
        }
        if (change.removedAllow.length) {
            parts.push(`permitido −${change.removedAllow.join(', ')}`);
        }
        if (change.addedDeny.length) {
            parts.push(`negado +${change.addedDeny.join(', ')}`);
        }
        if (change.removedDeny.length) {
            parts.push(`negado −${change.removedDeny.join(', ')}`);
        }
        return `${target}: ${parts.join('; ')}`;
    }).join('\n');
}

async function handleChannelCreateDelete(client, channel, created) {
    if (!channel.guild) return;
    if (!isCategoryEnabled(channel.guild.id, 'channels')) return;
    const eventAt = Date.now();
    const executor = await findExecutor(
        channel.guild,
        created ? AuditLogEvent.ChannelCreate : AuditLogEvent.ChannelDelete,
        channel.id,
        eventAt
    );
    await recordEvent(client, {
        guild: channel.guild,
        category: 'channels',
        event: created ? 'channel_create' : 'channel_delete',
        title: created ? '📁 Canal criado' : '🗑️ Canal excluído',
        summary: created
            ? `Canal <#${channel.id}> (${channel.name}) criado.`
            : `Canal ${channel.name} (${channel.id}) excluído.`,
        fields: [
            { name: 'Nome', value: channel.name ?? '—', inline: true },
            { name: 'Tipo', value: typeName(channel.type), inline: true },
            {
                name: 'Categoria',
                value: channel.parentId ? `<#${channel.parentId}>` : '(nenhuma)',
                inline: true
            },
            executorField(executor)
        ],
        actorId: executor?.id ?? null,
        targetId: channel.id,
        channelId: channel.id
    });
}

async function handleChannelUpdate(client, oldChannel, newChannel) {
    if (!newChannel.guild) return;
    if (!isCategoryEnabled(newChannel.guild.id, 'channels')) return;
    const changes = channelChanges(oldChannel, newChannel);
    if (!Object.keys(changes).length) return;
    const eventAt = Date.now();

    const fields = [
        { name: 'Canal', value: `<#${newChannel.id}> (${newChannel.name})` }
    ];
    const parts = [];
    if (changes.name) {
        parts.push('nome alterado');
        fields.push({
            name: 'Nome',
            value: `${changes.name.from ?? '—'} → ${changes.name.to ?? '—'}`
        });
    }
    if (changes.parent) {
        parts.push('categoria alterada');
        fields.push({
            name: 'Categoria',
            value: `${changes.parent.from ? `<#${changes.parent.from}>` : '(nenhuma)'} → ${changes.parent.to ? `<#${changes.parent.to}>` : '(nenhuma)'}`
        });
    }
    if (changes.overwrites) {
        parts.push('permissões alteradas');
        fields.push({
            name: 'Permissões específicas',
            value: overwriteLines(changes.overwrites)
        });
    }

    const executor = await findExecutor(
        newChannel.guild,
        [
            AuditLogEvent.ChannelUpdate,
            AuditLogEvent.ChannelOverwriteCreate,
            AuditLogEvent.ChannelOverwriteUpdate,
            AuditLogEvent.ChannelOverwriteDelete
        ],
        newChannel.id,
        eventAt
    );
    fields.push(executorField(executor));

    await recordEvent(client, {
        guild: newChannel.guild,
        category: 'channels',
        event: 'channel_update',
        title: '✏️ Canal atualizado',
        summary: `Canal ${newChannel.name}: ${parts.join(', ')}.`,
        fields,
        actorId: executor?.id ?? null,
        targetId: newChannel.id,
        channelId: newChannel.id,
        metadata: { changes: Object.keys(changes) }
    });
}

function registerChannelsAudit(client) {
    client.on('channelCreate', channel => {
        handleChannelCreateDelete(client, channel, true)
            .catch(error => console.error('[AUDIT:channels]', error.message));
    });
    client.on('channelDelete', channel => {
        handleChannelCreateDelete(client, channel, false)
            .catch(error => console.error('[AUDIT:channels]', error.message));
    });
    client.on('channelUpdate', (oldChannel, newChannel) => {
        handleChannelUpdate(client, oldChannel, newChannel)
            .catch(error => console.error('[AUDIT:channels]', error.message));
    });
}

module.exports = { registerChannelsAudit };
