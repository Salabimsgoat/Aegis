// Auditoria de membros: entrada/saída, apelido, cargos, expulsão,
// banimento/desbanimento e timeout.
const { AuditLogEvent } = require('discord.js');
const {
    isCategoryEnabled,
    recordEvent,
    findExecutor,
    executorField
} = require('./core');
const { memberChanges } = require('./diff');

const userLabel = user => user
    ? `<@${user.id}> (${user.tag ?? user.username ?? user.id})`
    : 'desconhecido';

async function handleMemberAdd(client, member) {
    if (!isCategoryEnabled(member.guild.id, 'members')) return;
    await recordEvent(client, {
        guild: member.guild,
        category: 'members',
        event: 'member_join',
        title: '👋 Membro entrou',
        summary: `${userLabel(member.user)} entrou no servidor.`,
        fields: [
            { name: 'Membro', value: userLabel(member.user), inline: true },
            {
                name: 'Conta criada em',
                value: member.user.createdAt
                    ? `<t:${Math.floor(member.user.createdTimestamp / 1000)}:f>`
                    : 'desconhecido',
                inline: true
            },
            {
                name: 'Total de membros',
                value: String(member.guild.memberCount ?? '—'),
                inline: true
            }
        ],
        targetId: member.id
    });
}

async function handleMemberRemove(client, member) {
    if (!isCategoryEnabled(member.guild.id, 'members')) return;
    const eventAt = Date.now();
    // Expulsão e banimento também disparam guildMemberRemove. Só os
    // Audit Logs distinguem: banimento é registrado pelo guildBanAdd,
    // expulsão vira log próprio e o resto é saída voluntária.
    const executor = await findExecutor(
        member.guild,
        [AuditLogEvent.MemberKick, AuditLogEvent.MemberBanAdd],
        member.id,
        eventAt
    );
    if (executor?.action === AuditLogEvent.MemberBanAdd) return;

    const kicked = executor?.action === AuditLogEvent.MemberKick;
    await recordEvent(client, {
        guild: member.guild,
        category: 'members',
        event: kicked ? 'member_kick' : 'member_leave',
        title: kicked ? '👢 Membro expulso' : '🚪 Membro saiu',
        summary: kicked
            ? `${userLabel(member.user)} foi expulso do servidor.`
            : `${userLabel(member.user)} saiu do servidor.`,
        fields: [
            { name: 'Membro', value: userLabel(member.user), inline: true },
            ...(kicked ? [executorField(executor)] : []),
            ...(kicked && executor.reason
                ? [{ name: 'Motivo (Audit Logs)', value: executor.reason }]
                : [])
        ],
        actorId: kicked ? executor.id : null,
        targetId: member.id
    });
}

async function handleMemberUpdate(client, oldMember, newMember) {
    if (!isCategoryEnabled(newMember.guild.id, 'members')) return;
    const changes = memberChanges(oldMember, newMember);
    if (!Object.keys(changes).length) return;
    const eventAt = Date.now();

    const fields = [{ name: 'Membro', value: userLabel(newMember.user) }];
    const parts = [];

    if (changes.nickname) {
        parts.push('apelido alterado');
        fields.push({
            name: 'Apelido',
            value: `${changes.nickname.from ?? '(nenhum)'} → ${changes.nickname.to ?? '(nenhum)'}`
        });
    }
    if (changes.roles?.added.length) {
        parts.push('cargos adicionados');
        fields.push({
            name: 'Cargos adicionados',
            value: changes.roles.added.map(id => `<@&${id}>`).join(' ')
        });
    }
    if (changes.roles?.removed.length) {
        parts.push('cargos removidos');
        fields.push({
            name: 'Cargos removidos',
            value: changes.roles.removed.map(id => `<@&${id}>`).join(' ')
        });
    }
    if (changes.timeout) {
        parts.push(changes.timeout.to ? 'timeout aplicado' : 'timeout removido');
        fields.push({
            name: 'Timeout',
            value: changes.timeout.to
                ? `Aplicado até <t:${Math.floor(changes.timeout.to / 1000)}:f>`
                : 'Removido'
        });
    }

    const executor = await findExecutor(
        newMember.guild,
        [AuditLogEvent.MemberUpdate, AuditLogEvent.MemberRoleUpdate],
        newMember.id,
        eventAt
    );
    fields.push(executorField(executor));

    await recordEvent(client, {
        guild: newMember.guild,
        category: 'members',
        event: 'member_update',
        title: '✏️ Membro atualizado',
        summary: `${userLabel(newMember.user)}: ${parts.join(', ')}.`,
        fields,
        actorId: executor?.id ?? null,
        targetId: newMember.id,
        metadata: { changes: Object.keys(changes) }
    });
}

async function handleBan(client, ban, banned) {
    if (!isCategoryEnabled(ban.guild.id, 'members')) return;
    const eventAt = Date.now();
    const executor = await findExecutor(
        ban.guild,
        banned ? AuditLogEvent.MemberBanAdd : AuditLogEvent.MemberBanRemove,
        ban.user.id,
        eventAt
    );
    const reason = ban.reason ?? executor?.reason ?? null;
    await recordEvent(client, {
        guild: ban.guild,
        category: 'members',
        event: banned ? 'member_ban' : 'member_unban',
        title: banned ? '🔨 Membro banido' : '♻️ Banimento removido',
        summary: banned
            ? `${userLabel(ban.user)} foi banido do servidor.`
            : `O banimento de ${userLabel(ban.user)} foi removido.`,
        fields: [
            { name: 'Membro', value: userLabel(ban.user), inline: true },
            executorField(executor),
            ...(reason ? [{ name: 'Motivo', value: reason }] : [])
        ],
        actorId: executor?.id ?? null,
        targetId: ban.user.id
    });
}

function registerMembersAudit(client) {
    client.on('guildMemberAdd', member => {
        handleMemberAdd(client, member)
            .catch(error => console.error('[AUDIT:members]', error.message));
    });
    client.on('guildMemberRemove', member => {
        handleMemberRemove(client, member)
            .catch(error => console.error('[AUDIT:members]', error.message));
    });
    client.on('guildMemberUpdate', (oldMember, newMember) => {
        handleMemberUpdate(client, oldMember, newMember)
            .catch(error => console.error('[AUDIT:members]', error.message));
    });
    client.on('guildBanAdd', ban => {
        handleBan(client, ban, true)
            .catch(error => console.error('[AUDIT:members]', error.message));
    });
    client.on('guildBanRemove', ban => {
        handleBan(client, ban, false)
            .catch(error => console.error('[AUDIT:members]', error.message));
    });
}

module.exports = { registerMembersAudit };
