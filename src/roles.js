const db = require('./database');

// Salvar e devolver cargos de salabim e mimas no Ꝭĝatum: se um dos
// dois sair e voltar, o Gael devolve os cargos antigos sozinho.
// Salabim era adm, Top 3 e fidelis — esses são garantidos pelo nome
// mesmo sem snapshot anterior.
const LEGATUM_ID = '1583160981956202627';
const SALABIM_ID = '1524775374809202819';
const MIMAS_ID = '1509917907822317702';
const TRACKED = [SALABIM_ID, MIMAS_ID];

db.exec(`
    CREATE TABLE IF NOT EXISTS saved_roles (
        guild_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        role_ids TEXT NOT NULL,
        saved_at INTEGER NOT NULL,
        PRIMARY KEY (guild_id, user_id)
    );
`);

const saveStmt = db.prepare(`
    INSERT INTO saved_roles (guild_id, user_id, role_ids, saved_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(guild_id, user_id) DO UPDATE SET
        role_ids = excluded.role_ids, saved_at = excluded.saved_at
`);
const loadStmt = db.prepare(
    'SELECT role_ids FROM saved_roles WHERE guild_id = ? AND user_id = ?');

function normalize(text) {
    return String(text || '')
        .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .toLowerCase().trim();
}

function snapshot(member) {
    if (!member || member.guild.id !== LEGATUM_ID) return;
    if (!TRACKED.includes(member.id)) return;
    const roleIds = [...member.roles.cache.keys()]
        .filter(id => id !== member.guild.id);
    if (!roleIds.length) return; // parcial sem cargos: mantém o salvo
    saveStmt.run(member.guild.id, member.id,
        JSON.stringify(roleIds), Date.now());
    console.log('[CARGOS] snapshot de', member.user?.username ?? member.id,
        roleIds.length, 'cargos');
}

async function snapshotTracked(client) {
    const guild = client.guilds.cache.get(LEGATUM_ID);
    if (!guild) return;
    for (const userId of TRACKED) {
        const member = await guild.members.fetch(userId).catch(() => null);
        if (member) snapshot(member);
    }
}

function namedRoles(guild, me) {
    // Cargos antigos do salabim pelo nome: adm, Top 3, fidelis e o
    // novo Emblemático do 2º lugar do rank.
    const roles = [...guild.roles.cache.values()]
        .filter(role => !role.managed && role.id !== guild.id
            && (!me || role.position < me.roles.highest.position));
    const found = [];
    const adm = roles
        .filter(role => /adm/.test(normalize(role.name)))
        .sort((a, b) => b.position - a.position)[0];
    if (adm) found.push(adm);
    for (const wanted of ['top 3', 'fidelis', 'emblematico']) {
        const role = roles.find(item => normalize(item.name) === wanted)
            ?? roles.find(item => normalize(item.name).includes(wanted));
        if (role && !found.some(item => item.id === role.id)) {
            found.push(role);
        }
    }
    return found;
}

async function restore(member) {
    if (member.guild.id !== LEGATUM_ID) return;
    if (!TRACKED.includes(member.id)) return;
    const guild = member.guild;
    const me = guild.members.me
        ?? await guild.members.fetchMe().catch(() => null);
    if (!me?.permissions?.has('ManageRoles')) {
        console.error('[CARGOS] sem Gerenciar cargos em', guild.name);
        return;
    }
    await guild.roles.fetch().catch(() => null);
    const wanted = new Map();
    const saved = loadStmt.get(guild.id, member.id);
    if (saved) {
        for (const roleId of JSON.parse(saved.role_ids)) {
            const role = guild.roles.cache.get(roleId);
            if (role && !role.managed
                && role.position < me.roles.highest.position) {
                wanted.set(role.id, role);
            }
        }
    }
    if (member.id === SALABIM_ID) {
        for (const role of namedRoles(guild, me)) {
            wanted.set(role.id, role);
        }
        const candidates = [...guild.roles.cache.values()]
            .filter(role => /adm|fidelis|emblem|top 3/.test(
                normalize(role.name)))
            .map(role => `${role.name}(pos ${role.position}`
                + `${role.managed ? ', gerenciado' : ''})`)
            .join(', ');
        console.log('[CARGOS] candidatos do salabim:', candidates,
            '| topo do Gael pos', me.roles.highest.position,
            '| cargos atuais:', [...member.roles.cache.values()]
                .map(role => role.name).join(', '));
    }
    const missing = [...wanted.values()]
        .filter(role => !member.roles.cache.has(role.id));
    if (!missing.length) {
        console.log('[CARGOS] nada a devolver para',
            member.user?.username ?? member.id);
        return;
    }
    await member.roles.add(missing,
        'Gael devolvendo os cargos antigos')
        .then(() => console.log('[CARGOS] devolvidos',
            missing.map(role => role.name).join(', '), 'para',
            member.user?.username ?? member.id))
        .catch(error => console.error('[CARGOS] devolver', error.message));
}

function registerRoles(client) {
    client.on('guildMemberRemove', member => {
        snapshot(member);
    });
    client.on('guildMemberAdd', member => {
        restore(member).catch(error =>
            console.error('[CARGOS]', error.message));
    });
    client.on('guildMemberUpdate', (oldMember, newMember) => {
        snapshot(newMember);
    });
    client.once('clientReady', async () => {
        // Se salabim/mimas já estiverem no servidor quando o bot
        // liga (voltaram com ele offline), devolve os cargos agora.
        const guild = client.guilds.cache.get(LEGATUM_ID);
        if (guild) {
            for (const userId of TRACKED) {
                const member = await guild.members.fetch(userId)
                    .catch(() => null);
                if (member) await restore(member).catch(() => {});
            }
        }
        snapshotTracked(client).catch(() => {});
        setInterval(() => snapshotTracked(client).catch(() => {}),
            10 * 60 * 1000);
    });
}

module.exports = { registerRoles };
