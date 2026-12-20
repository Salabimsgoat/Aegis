const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Banco temporário antes de carregar qualquer módulo que use o DB.
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gael-audit-'));
process.env.DATABASE_PATH = path.join(tmpDir, 'test.db');
process.env.SOURCE_GUILD_ID = '111111111111111111';

const { PermissionFlagsBits, AuditLogEvent } = require('discord.js');
const db = require('../src/database');
const {
    diffPermissions,
    diffRoles,
    diffOverwrites,
    memberChanges,
    channelChanges,
    roleChanges,
    formatDuration
} = require('../src/audit/diff');
const {
    recordEvent,
    findExecutor,
    purgeExpiredEvents,
    sanitizeMetadata
} = require('../src/audit/core');
const { handleMessageDelete } = require('../src/audit/messages');

const GUILD_ID = process.env.SOURCE_GUILD_ID;
const LOG_CHANNEL_ID = '222222222222222222';

function fakeGuild(overrides = {}) {
    return {
        id: GUILD_ID,
        name: 'Origem',
        roles: { everyone: { id: GUILD_ID } },
        members: {
            me: {
                permissions: { has: () => true }
            }
        },
        ...overrides
    };
}

function fakeClient(sent) {
    return {
        user: { id: 'gael' },
        channels: {
            fetch: async id => ({
                id,
                guild: { id: 'servidor-privado' },
                isTextBased: () => true,
                permissionsFor: () => ({ has: () => true }),
                send: async payload => { sent.push(payload); }
            })
        }
    };
}

function setSettings(patch = {}) {
    db.prepare(`INSERT INTO log_links (guild_id, destination_id, enabled)
        VALUES (?, '333333333333333333', 1)
        ON CONFLICT(guild_id) DO UPDATE SET
            destination_id = excluded.destination_id, enabled = 1`).run(GUILD_ID);
    const values = {
        members_enabled: 1,
        messages_enabled: 1,
        channels_enabled: 1,
        roles_enabled: 1,
        voice_enabled: 1,
        retention_days: 30,
        enabled: 1,
        ...patch
    };
    db.prepare(`
        INSERT INTO audit_settings (
            guild_id, channel_id, voice_enabled, moderation_enabled,
            members_enabled, messages_enabled, channels_enabled,
            roles_enabled, reports_enabled, retention_days,
            authorized_by, authorized_at, enabled
        ) VALUES (?, ?, ?, 0, ?, ?, ?, ?, 0, ?, '999', ?, ?)
        ON CONFLICT(guild_id) DO UPDATE SET
            members_enabled = excluded.members_enabled,
            messages_enabled = excluded.messages_enabled,
            channels_enabled = excluded.channels_enabled,
            roles_enabled = excluded.roles_enabled,
            voice_enabled = excluded.voice_enabled,
            retention_days = excluded.retention_days,
            enabled = excluded.enabled
    `).run(
        GUILD_ID,
        LOG_CHANNEL_ID,
        values.voice_enabled,
        values.members_enabled,
        values.messages_enabled,
        values.channels_enabled,
        values.roles_enabled,
        values.retention_days,
        Date.now(),
        values.enabled
    );
}

test('diff de permissões de cargo', () => {
    const before = PermissionFlagsBits.ViewChannel
        | PermissionFlagsBits.SendMessages;
    const after = PermissionFlagsBits.ViewChannel
        | PermissionFlagsBits.ManageMessages;
    const diff = diffPermissions(before, after);
    assert.deepEqual(diff.added, ['ManageMessages']);
    assert.deepEqual(diff.removed, ['SendMessages']);
});

test('diff de cargos do membro', () => {
    const diff = diffRoles(['1', '2'], ['2', '3']);
    assert.deepEqual(diff.added, ['3']);
    assert.deepEqual(diff.removed, ['1']);
});

test('diff de overwrites de canal resume allow/deny por alvo', () => {
    const before = [{
        id: 'role1',
        type: 0,
        allow: PermissionFlagsBits.ViewChannel,
        deny: 0n
    }];
    const after = [{
        id: 'role1',
        type: 0,
        allow: 0n,
        deny: PermissionFlagsBits.ViewChannel
            | PermissionFlagsBits.SendMessages
    }, {
        id: 'user1',
        type: 1,
        allow: PermissionFlagsBits.ViewChannel,
        deny: 0n
    }];
    const changes = diffOverwrites(before, after);
    assert.equal(changes.length, 2);
    const role = changes.find(change => change.id === 'role1');
    assert.deepEqual(role.removedAllow, ['ViewChannel']);
    assert.deepEqual(
        role.addedDeny.sort(),
        ['SendMessages', 'ViewChannel']
    );
    const user = changes.find(change => change.id === 'user1');
    assert.equal(user.created, true);
    assert.deepEqual(user.addedAllow, ['ViewChannel']);
});

test('mudanças de membro: apelido, cargos e timeout', () => {
    const changes = memberChanges(
        {
            nickname: 'Antigo',
            roles: ['1'],
            communicationDisabledUntilTimestamp: null
        },
        {
            nickname: 'Novo',
            roles: ['1', '2'],
            communicationDisabledUntilTimestamp: Date.now() + 60000
        }
    );
    assert.deepEqual(changes.nickname, { from: 'Antigo', to: 'Novo' });
    assert.deepEqual(changes.roles.added, ['2']);
    assert.ok(changes.timeout.to > Date.now());
});

test('mudanças de canal e cargo', () => {
    const channel = channelChanges(
        { name: 'geral', parentId: 'cat1', permissionOverwrites: [] },
        { name: 'bate-papo', parentId: 'cat2', permissionOverwrites: [] }
    );
    assert.deepEqual(channel.name, { from: 'geral', to: 'bate-papo' });
    assert.deepEqual(channel.parent, { from: 'cat1', to: 'cat2' });

    const role = roleChanges(
        {
            name: 'Mod',
            hexColor: '#000000',
            permissions: PermissionFlagsBits.ViewChannel,
            hoist: false,
            mentionable: false
        },
        {
            name: 'Moderador',
            hexColor: '#ff0000',
            permissions: PermissionFlagsBits.ViewChannel
                | PermissionFlagsBits.KickMembers,
            hoist: true,
            mentionable: false
        }
    );
    assert.deepEqual(role.name, { from: 'Mod', to: 'Moderador' });
    assert.deepEqual(role.color, { from: '#000000', to: '#ff0000' });
    assert.deepEqual(role.permissions.added, ['KickMembers']);
    assert.deepEqual(role.hoist, { from: false, to: true });
});

test('formatação de duração', () => {
    assert.equal(formatDuration(5), '5s');
    assert.equal(formatDuration(125), '2min 5s');
    assert.equal(formatDuration(3725), '1h 2min');
    assert.equal(formatDuration(0), '0s');
});

test('metadados nunca carregam conteúdo de mensagem', () => {
    const clean = sanitizeMetadata({
        content: 'segredo',
        nested: { texto: 'segredo', count: 3 },
        channelId: '123'
    });
    assert.deepEqual(clean, { nested: { count: 3 }, channelId: '123' });
});

test('recordEvent registra com expiração e envia embed; categoria desligada não registra', async () => {
    setSettings();
    const sent = [];
    const ok = await recordEvent(fakeClient(sent), {
        guild: fakeGuild(),
        category: 'members',
        event: 'member_join',
        title: 'Membro entrou',
        summary: 'Alguém entrou.',
        targetId: '333'
    });
    assert.equal(ok, true);
    assert.equal(sent.length, 1);
    const row = db.prepare(`
        SELECT * FROM audit_events WHERE event = 'member_join'
    `).get();
    assert.ok(row);
    const expectedExpiry = row.created_at + 30 * 24 * 60 * 60 * 1000;
    assert.equal(row.expires_at, expectedExpiry);

    setSettings({ messages_enabled: 0 });
    const blocked = await recordEvent(fakeClient(sent), {
        guild: fakeGuild(),
        category: 'messages',
        event: 'message_delete',
        title: 'Mensagem excluída',
        summary: 'Não deve registrar.'
    });
    assert.equal(blocked, false);
    assert.equal(sent.length, 1);
    setSettings();
});

test('expurgo apaga só eventos expirados', () => {
    const now = Date.now();
    const insert = db.prepare(`
        INSERT INTO audit_events (
            guild_id, category, event, summary, created_at, expires_at
        ) VALUES (?, 'members', ?, 'x', ?, ?)
    `);
    insert.run(GUILD_ID, 'expirado', now - 10000, now - 1);
    insert.run(GUILD_ID, 'vigente', now, now + 10000);
    const removed = purgeExpiredEvents(now);
    assert.ok(removed >= 1);
    assert.equal(
        db.prepare(`SELECT COUNT(*) AS n FROM audit_events WHERE event = 'expirado'`).get().n,
        0
    );
    assert.equal(
        db.prepare(`SELECT COUNT(*) AS n FROM audit_events WHERE event = 'vigente'`).get().n,
        1
    );
});

test('executor só é identificado com confirmação dos Audit Logs', async () => {
    const eventAt = Date.now();
    const guild = fakeGuild({
        fetchAuditLogs: async () => ({
            entries: new Map([['1', {
                action: AuditLogEvent.MemberKick,
                targetId: '444',
                createdTimestamp: eventAt + 100,
                executor: { id: '555', tag: 'mod#0001' },
                reason: 'spam'
            }]])
        })
    });
    const found = await findExecutor(
        guild, AuditLogEvent.MemberKick, '444', eventAt,
        { delayMs: 0, retryDelayMs: 0 }
    );
    assert.equal(found.id, '555');

    const notFound = await findExecutor(
        guild, AuditLogEvent.MemberKick, 'outro-alvo', eventAt,
        { delayMs: 0, retryDelayMs: 0 }
    );
    assert.equal(notFound, null);

    const noPermission = fakeGuild({
        members: { me: { permissions: { has: () => false } } },
        fetchAuditLogs: async () => { throw new Error('sem permissão'); }
    });
    assert.equal(
        await findExecutor(
            noPermission, AuditLogEvent.MemberKick, '444', eventAt,
            { delayMs: 0, retryDelayMs: 0 }
        ),
        null
    );
});

test('exclusão de mensagem não persiste conteúdo em lugar nenhum', async () => {
    setSettings();
    const sent = [];
    const secret = 'CONTEUDO-SECRETO-DA-MENSAGEM';
    const message = {
        id: '777',
        guild: fakeGuild({
            fetchAuditLogs: async () => ({ entries: new Map() })
        }),
        channelId: '888',
        channel: { id: '888' },
        author: { id: '999', tag: 'alguem#0001', bot: false },
        content: secret,
        createdTimestamp: Date.now() - 60000
    };
    await handleMessageDelete(fakeClient(sent), message);

    const rows = db.prepare(`
        SELECT summary, metadata FROM audit_events
        WHERE event = 'message_delete'
    `).all();
    assert.ok(rows.length >= 1);
    for (const row of rows) {
        assert.ok(!row.summary.includes(secret));
        assert.ok(!(row.metadata ?? '').includes(secret));
    }
    assert.ok(!JSON.stringify(sent).includes(secret));
});

test('mensagem no canal de logs e DM são ignoradas', async () => {
    setSettings();
    const sent = [];
    await handleMessageDelete(fakeClient(sent), {
        id: '1',
        guild: fakeGuild(),
        channelId: LOG_CHANNEL_ID,
        author: { id: '9', bot: false }
    });
    await handleMessageDelete(fakeClient(sent), {
        id: '2',
        guild: null,
        channelId: 'dm',
        author: { id: '9', bot: false }
    });
    assert.equal(sent.length, 0);
});

test('/config sem opções: nenhum campo obrigatório e acha o #log restrito', () => {
    const { linkCommands, findLogChannel } = require('../src/link');
    const config = linkCommands.find(c => c.name === 'config').toJSON();
    assert.ok(config.options.every(o => !o.required));
    const { PermissionFlagsBits, ChannelType } = require('discord.js');
    const perms = view => ({ has: flags =>
        (Array.isArray(flags) ? flags : [flags])
            .every(f => f === PermissionFlagsBits.ViewChannel ? view : true) });
    const channel = (name, everyoneCanView) => ({
        name, type: ChannelType.GuildText,
        permissionsFor: who => perms(who === 'everyone' ? everyoneCanView : true)
    });
    const guild = {
        roles: { everyone: 'everyone' },
        channels: { cache: new Map([
            ['1', channel('geral', true)],
            ['2', channel('log', true)],
            ['3', channel('✦・log', false)]
        ]) }
    };
    assert.equal(findLogChannel(guild, 'bot').name, '✦・log');
});

test('repasse: mensagem do canal de log vai para o servidor privado', async () => {
    const { relayMessage } = require('../src/audit/relay');
    const sent = [];
    const destination = {
        isTextBased: () => true,
        send: async payload => { sent.push(payload); }
    };
    const client = {
        user: { id: 'gael' },
        channels: { fetch: async () => destination }
    };
    process.env.SOURCE_GUILD_ID = 'origem';
    process.env.LOG_CHANNEL_ID = 'log';
    const db = require('../src/database');
    db.prepare(`INSERT INTO audit_settings
        (guild_id, channel_id, reports_enabled, enabled,
         authorized_by, authorized_at)
        VALUES ('origem', 'log', 1, 1, 'dono', 1)
        ON CONFLICT(guild_id) DO UPDATE SET
            channel_id='log', reports_enabled=1, enabled=1`).run();
    db.prepare(`INSERT INTO log_links (guild_id, destination_id, enabled)
        VALUES ('origem', 'destino', 1)
        ON CONFLICT(guild_id) DO UPDATE SET
            destination_id='destino', enabled=1`).run();
    const message = {
        guildId: 'origem', channelId: 'log',
        author: { id: 'aurora' },
        content: '@ryuiex mensagem deletada',
        embeds: [{ data: { title: 'Log', description: 'detalhes' } }],
        attachments: new Map([['1', {
            name: 'deleted.log', size: 10, url: 'https://exemplo/deleted.log'
        }]])
    };
    const fakeFetch = async () => ({
        ok: true, arrayBuffer: async () => new TextEncoder().encode('conteudo').buffer
    });
    assert.equal(await relayMessage(client, message, fakeFetch), true);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].content, '@ryuiex mensagem deletada');
    assert.equal(sent[0].embeds.length, 1);
    assert.equal(sent[0].files.length, 1);
    assert.deepEqual(sent[0].allowedMentions, { parse: [] });
    // A própria mensagem do Gael nunca é repassada (sem loop).
    assert.equal(await relayMessage(client,
        { ...message, author: { id: 'gael' } }, fakeFetch), false);
    assert.equal(sent.length, 1);
});

test('rank automático: conta todo mundo, respeita /sairranking, auditoria segue voluntária', () => {
    const db = require('../src/database');
    const { eligible, autoEnabled } = require('../src/voice');
    db.prepare(`INSERT INTO voice_settings (guild_id, auto_enabled, authorized_by, authorized_at)
        VALUES ('g-auto', 1, 'adm', 1)
        ON CONFLICT(guild_id) DO UPDATE SET auto_enabled=1`).run();
    const state = (userId, bot = false) => ({
        channelId: 'call-qualquer', id: userId,
        guild: { id: 'g-auto' },
        member: { user: { bot } }
    });
    assert.equal(autoEnabled('g-auto'), true);
    assert.equal(eligible(state('membro')), true);
    assert.equal(eligible(state('robo', true)), false);
    assert.equal(eligible(state('membro'), true), false);
    db.prepare(`INSERT OR IGNORE INTO voice_optout VALUES ('g-auto', 'membro')`).run();
    assert.equal(eligible(state('membro')), false);
});

test('logs do Gael vão para o Aegis, nunca para o canal de log da origem', async () => {
    const db = require('../src/database');
    const { recordEvent } = require('../src/audit/core');
    process.env.SOURCE_GUILD_ID = 'origem2';
    db.prepare(`INSERT INTO audit_settings
        (guild_id, channel_id, members_enabled, reports_enabled, enabled,
         authorized_by, authorized_at)
        VALUES ('origem2', 'log-origem', 1, 1, 1, 'dono', 1)
        ON CONFLICT(guild_id) DO UPDATE SET
            channel_id='log-origem', members_enabled=1,
            reports_enabled=1, enabled=1`).run();
    db.prepare(`INSERT INTO log_links (guild_id, destination_id, enabled)
        VALUES ('origem2', 'canal-aegis', 1)
        ON CONFLICT(guild_id) DO UPDATE SET
            destination_id='canal-aegis', enabled=1`).run();
    const sentTo = [];
    const client = {
        user: { id: 'gael' },
        channels: { fetch: async id => ({
            isTextBased: () => true,
            guild: { id: id === 'canal-aegis' ? 'aegis' : 'origem2' },
            permissionsFor: () => ({ has: () => true }),
            send: async () => { sentTo.push(id); }
        }) }
    };
    const guild = { id: 'origem2', roles: { everyone: 'everyone' } };
    assert.equal(await recordEvent(client, {
        guild, category: 'members', event: 'member_join',
        title: 'Entrada', summary: 'alguém entrou'
    }), true);
    assert.deepEqual(sentTo, ['canal-aegis']);
});

test('quadro de rank se atualiza sozinho editando a mensagem', async () => {
    const db = require('../src/database');
    const { updateRankBoards } = require('../src/commands');
    db.prepare(`INSERT INTO voice_settings (guild_id, auto_enabled, authorized_by, authorized_at)
        VALUES ('g-rank', 1, 'adm', 1)
        ON CONFLICT(guild_id) DO UPDATE SET auto_enabled=1`).run();
    db.prepare(`INSERT INTO voice_stats (guild_id, user_id, total_seconds)
        VALUES ('g-rank', 'u1', 3661)
        ON CONFLICT(guild_id, user_id) DO UPDATE SET total_seconds=3661`).run();
    db.prepare(`INSERT INTO rank_boards (guild_id, channel_id, message_id)
        VALUES ('g-rank', 'c1', 'm1')
        ON CONFLICT(guild_id) DO UPDATE SET channel_id='c1', message_id='m1'`).run();
    let edited = null;
    const client = { channels: { fetch: async () => ({
        messages: { fetch: async () => ({
            edit: async payload => { edited = payload; }
        }) }
    }) } };
    await updateRankBoards(client);
    assert.ok(edited);
    assert.match(edited.embeds[0].data.description, /@Champion.*61.*pts \(1h 1min\)/);
});

test('card de rank: nível, XP, streak e PNG gerado', async () => {
    const { levelFromXp, xpFromSeconds, streakFromDays, renderRankCard } =
        require('../src/rankcard');
    assert.equal(xpFromSeconds(3600), 600);
    assert.equal(levelFromXp(0).level, 1);
    assert.ok(levelFromXp(600).level >= 3);
    assert.equal(streakFromDays(
        ['2026-12-18', '2026-12-19', '2026-12-20'], '2026-12-20'), 3);
    assert.equal(streakFromDays(['2026-12-18'], '2026-12-20'), 0);
    const png = await renderRankCard({
        displayName: 'ryuiex', avatarUrl: null, seconds: 36000,
        rank: 1, totalRanked: 41, streak: 14
    });
    assert.equal(png.subarray(0, 4).toString('hex'), '89504e47');
    assert.ok(png.length > 5000);
});

test('card de rank animado gera GIF', async () => {
    const { renderRankCardGif } = require('../src/rankcard');
    const gif = await renderRankCardGif({
        displayName: 'ryuiex', avatarUrl: null, seconds: 3600,
        rank: 2, totalRanked: 10, streak: 3
    });
    assert.equal(gif.subarray(0, 6).toString(), 'GIF89a');
    assert.ok(gif.length > 10000);
});
