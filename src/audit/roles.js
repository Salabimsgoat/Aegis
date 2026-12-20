// Auditoria de cargos: criação/exclusão, nome, cor e permissões.
const { AuditLogEvent } = require('discord.js');
const {
    isCategoryEnabled,
    recordEvent,
    findExecutor,
    executorField
} = require('./core');
const { roleChanges, permissionNames } = require('./diff');

async function handleRoleCreateDelete(client, role, created) {
    if (!isCategoryEnabled(role.guild.id, 'roles')) return;
    const eventAt = Date.now();
    const executor = await findExecutor(
        role.guild,
        created ? AuditLogEvent.RoleCreate : AuditLogEvent.RoleDelete,
        role.id,
        eventAt
    );
    const permissions = permissionNames(role.permissions);
    await recordEvent(client, {
        guild: role.guild,
        category: 'roles',
        event: created ? 'role_create' : 'role_delete',
        title: created ? '🏷️ Cargo criado' : '🗑️ Cargo excluído',
        summary: created
            ? `Cargo <@&${role.id}> (${role.name}) criado.`
            : `Cargo ${role.name} (${role.id}) excluído.`,
        fields: [
            { name: 'Nome', value: role.name, inline: true },
            { name: 'Cor', value: role.hexColor ?? '—', inline: true },
            {
                name: 'Permissões',
                value: permissions.length ? permissions.join(', ') : '(nenhuma)'
            },
            executorField(executor)
        ],
        actorId: executor?.id ?? null,
        targetId: role.id
    });
}

async function handleRoleUpdate(client, oldRole, newRole) {
    if (!isCategoryEnabled(newRole.guild.id, 'roles')) return;
    const changes = roleChanges(oldRole, newRole);
    if (!Object.keys(changes).length) return;
    const eventAt = Date.now();

    const fields = [
        { name: 'Cargo', value: `<@&${newRole.id}> (${newRole.name})` }
    ];
    const parts = [];
    if (changes.name) {
        parts.push('nome alterado');
        fields.push({
            name: 'Nome',
            value: `${changes.name.from ?? '—'} → ${changes.name.to ?? '—'}`
        });
    }
    if (changes.color) {
        parts.push('cor alterada');
        fields.push({
            name: 'Cor',
            value: `${changes.color.from ?? '—'} → ${changes.color.to ?? '—'}`
        });
    }
    if (changes.permissions?.added.length) {
        parts.push('permissões adicionadas');
        fields.push({
            name: 'Permissões adicionadas',
            value: changes.permissions.added.join(', ')
        });
    }
    if (changes.permissions?.removed.length) {
        parts.push('permissões removidas');
        fields.push({
            name: 'Permissões removidas',
            value: changes.permissions.removed.join(', ')
        });
    }
    if (changes.hoist) {
        parts.push('exibição separada alterada');
        fields.push({
            name: 'Exibir separado',
            value: `${changes.hoist.from ? 'sim' : 'não'} → ${changes.hoist.to ? 'sim' : 'não'}`
        });
    }
    if (changes.mentionable) {
        parts.push('menção alterada');
        fields.push({
            name: 'Mencionável',
            value: `${changes.mentionable.from ? 'sim' : 'não'} → ${changes.mentionable.to ? 'sim' : 'não'}`
        });
    }

    const executor = await findExecutor(
        newRole.guild,
        AuditLogEvent.RoleUpdate,
        newRole.id,
        eventAt
    );
    fields.push(executorField(executor));

    await recordEvent(client, {
        guild: newRole.guild,
        category: 'roles',
        event: 'role_update',
        title: '✏️ Cargo atualizado',
        summary: `Cargo ${newRole.name}: ${parts.join(', ')}.`,
        fields,
        actorId: executor?.id ?? null,
        targetId: newRole.id,
        metadata: { changes: Object.keys(changes) }
    });
}

function registerRolesAudit(client) {
    client.on('guildRoleCreate', role => {
        handleRoleCreateDelete(client, role, true)
            .catch(error => console.error('[AUDIT:roles]', error.message));
    });
    client.on('guildRoleDelete', role => {
        handleRoleCreateDelete(client, role, false)
            .catch(error => console.error('[AUDIT:roles]', error.message));
    });
    client.on('guildRoleUpdate', (oldRole, newRole) => {
        handleRoleUpdate(client, oldRole, newRole)
            .catch(error => console.error('[AUDIT:roles]', error.message));
    });
}

module.exports = { registerRolesAudit };
