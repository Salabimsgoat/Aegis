// Funções puras de comparação/formatação usadas pelos módulos de
// auditoria. Separadas para poderem ser testadas sem o Discord.
const { PermissionsBitField } = require('discord.js');

function permissionNames(bitfield) {
    if (bitfield === null || bitfield === undefined) return [];
    const value = typeof bitfield === 'object' && 'bitfield' in bitfield
        ? bitfield.bitfield
        : bitfield;
    try {
        return new PermissionsBitField(BigInt(value)).toArray();
    } catch {
        return [];
    }
}

function diffPermissions(oldBits, newBits) {
    const before = new Set(permissionNames(oldBits));
    const after = new Set(permissionNames(newBits));
    return {
        added: [...after].filter(name => !before.has(name)),
        removed: [...before].filter(name => !after.has(name))
    };
}

function toIdArray(roles) {
    if (!roles) return [];
    if (Array.isArray(roles)) {
        return roles.map(role => (typeof role === 'string' ? role : role.id));
    }
    // Collection/Map do discord.js (member.roles.cache)
    if (roles.cache) return [...roles.cache.keys()];
    if (typeof roles.keys === 'function') return [...roles.keys()];
    return [];
}

function diffRoles(oldRoles, newRoles) {
    const before = new Set(toIdArray(oldRoles));
    const after = new Set(toIdArray(newRoles));
    return {
        added: [...after].filter(id => !before.has(id)),
        removed: [...before].filter(id => !after.has(id))
    };
}

function normalizeOverwrites(overwrites) {
    if (!overwrites) return [];
    const list = Array.isArray(overwrites)
        ? overwrites
        : overwrites.cache
            ? [...overwrites.cache.values()]
            : typeof overwrites.values === 'function'
                ? [...overwrites.values()]
                : [];
    return list.map(overwrite => ({
        id: overwrite.id,
        type: overwrite.type,
        allow: overwrite.allow,
        deny: overwrite.deny
    }));
}

// Compara as permissões específicas (overwrites) de um canal e resume
// apenas o que mudou, por alvo (cargo/membro).
function diffOverwrites(oldOverwrites, newOverwrites) {
    const before = new Map(
        normalizeOverwrites(oldOverwrites).map(item => [item.id, item])
    );
    const after = new Map(
        normalizeOverwrites(newOverwrites).map(item => [item.id, item])
    );
    const changes = [];

    for (const id of new Set([...before.keys(), ...after.keys()])) {
        const oldItem = before.get(id);
        const newItem = after.get(id);
        const allow = diffPermissions(oldItem?.allow, newItem?.allow);
        const deny = diffPermissions(oldItem?.deny, newItem?.deny);
        if (
            !allow.added.length && !allow.removed.length &&
            !deny.added.length && !deny.removed.length
        ) {
            continue;
        }
        changes.push({
            id,
            type: (newItem ?? oldItem).type,
            created: !oldItem,
            deleted: !newItem,
            addedAllow: allow.added,
            removedAllow: allow.removed,
            addedDeny: deny.added,
            removedDeny: deny.removed
        });
    }
    return changes;
}

function timeoutOf(member) {
    if (!member) return null;
    const value = member.communicationDisabledUntilTimestamp
        ?? member.communicationDisabledUntil
        ?? null;
    if (!value) return null;
    const timestamp = value instanceof Date ? value.getTime() : Number(value);
    return timestamp > Date.now() ? timestamp : null;
}

function memberChanges(oldMember, newMember) {
    const changes = {};
    const oldNick = oldMember?.nickname ?? null;
    const newNick = newMember?.nickname ?? null;
    if (oldNick !== newNick) {
        changes.nickname = { from: oldNick, to: newNick };
    }
    const roles = diffRoles(oldMember?.roles, newMember?.roles);
    if (roles.added.length || roles.removed.length) {
        changes.roles = roles;
    }
    const oldTimeout = timeoutOf(oldMember);
    const newTimeout = timeoutOf(newMember);
    if (oldTimeout !== newTimeout) {
        changes.timeout = { from: oldTimeout, to: newTimeout };
    }
    return changes;
}

function channelChanges(oldChannel, newChannel) {
    const changes = {};
    if ((oldChannel?.name ?? null) !== (newChannel?.name ?? null)) {
        changes.name = { from: oldChannel?.name ?? null, to: newChannel?.name ?? null };
    }
    const oldParent = oldChannel?.parentId ?? null;
    const newParent = newChannel?.parentId ?? null;
    if (oldParent !== newParent) {
        changes.parent = { from: oldParent, to: newParent };
    }
    const overwrites = diffOverwrites(
        oldChannel?.permissionOverwrites,
        newChannel?.permissionOverwrites
    );
    if (overwrites.length) changes.overwrites = overwrites;
    return changes;
}

function roleChanges(oldRole, newRole) {
    const changes = {};
    if ((oldRole?.name ?? null) !== (newRole?.name ?? null)) {
        changes.name = { from: oldRole?.name ?? null, to: newRole?.name ?? null };
    }
    const oldColor = oldRole?.hexColor ?? oldRole?.color ?? null;
    const newColor = newRole?.hexColor ?? newRole?.color ?? null;
    if (oldColor !== newColor) {
        changes.color = { from: oldColor, to: newColor };
    }
    const permissions = diffPermissions(
        oldRole?.permissions,
        newRole?.permissions
    );
    if (permissions.added.length || permissions.removed.length) {
        changes.permissions = permissions;
    }
    if (Boolean(oldRole?.hoist) !== Boolean(newRole?.hoist)) {
        changes.hoist = { from: Boolean(oldRole?.hoist), to: Boolean(newRole?.hoist) };
    }
    if (Boolean(oldRole?.mentionable) !== Boolean(newRole?.mentionable)) {
        changes.mentionable = {
            from: Boolean(oldRole?.mentionable),
            to: Boolean(newRole?.mentionable)
        };
    }
    return changes;
}

function formatDuration(totalSeconds) {
    const seconds = Math.max(0, Math.floor(totalSeconds || 0));
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = seconds % 60;
    if (h > 0) return `${h}h ${m}min`;
    if (m > 0) return `${m}min ${s}s`;
    return `${s}s`;
}

module.exports = {
    permissionNames,
    diffPermissions,
    diffRoles,
    diffOverwrites,
    memberChanges,
    channelChanges,
    roleChanges,
    formatDuration
};
