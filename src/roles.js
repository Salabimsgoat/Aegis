const db = require('./database');

// Salvar e devolver cargos de salabim e mimas no Ꝭĝatum: se um dos
// dois sair e voltar, o Gael devolve os cargos antigos sozinho.
// Salabim era adm, Top 3 e fidelis — esses são garantidos pelo nome
// mesmo sem snapshot anterior. Como 2º do rank de voz, ele fica com
// Emblemático + Top 3 (cumulativo).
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
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, ' ')
        .trim()
        .replace(/\s+/g, ' ');
}

// Trava simples para restauração e rank não criarem o mesmo cargo
// duas vezes quando rodam juntos logo após o boot.
let roleLock = Promise.resolve();
function withRoleLock(fn) {
    const run = roleLock.then(fn, fn);
    roleLock = run.catch(() => {});
    return run;
}

async function freshMember(member) {
    if (!member?.guild || !member?.id) return member;
    return await member.guild.members
        .fetch({ user: member.id, force: true })
        .catch(() => member);
}

async function snapshot(member, { fetch = true } = {}) {
    if (!member || member.guild.id !== LEGATUM_ID) return;
    if (!TRACKED.includes(member.id)) return;
    const fresh = fetch ? await freshMember(member) : member;
    const current = [...fresh.roles.cache.keys()]
        .filter(id => id !== fresh.guild.id);
    // União com o já salvo: o snapshot nunca encolhe a lista, mesmo
    // se o membro voltar sem cargos ou o evento vier parcial.
    const saved = loadStmt.get(fresh.guild.id, fresh.id);
    const union = new Set(current);
    if (saved) {
        try {
            for (const roleId of JSON.parse(saved.role_ids)) {
                union.add(roleId);
            }
        } catch { /* snapshot antigo ilegível: mantém o atual */ }
    }
    if (!union.size) return;
    saveStmt.run(fresh.guild.id, fresh.id,
        JSON.stringify([...union]), Date.now());
    console.log('[CARGOS] snapshot de',
        fresh.user?.username ?? fresh.id, union.size, 'cargos (união)');
}

async function snapshotTracked(client) {
    const guild = client.guilds.cache.get(LEGATUM_ID);
    if (!guild) return;
    for (const userId of TRACKED) {
        const member = await guild.members
            .fetch({ user: userId, force: true }).catch(() => null);
        if (member) await snapshot(member, { fetch: false });
    }
}

function matchingRoles(guild, patterns) {
    // Ordem dos padrões = prioridade (exato/palavra antes de trecho);
    // dentro de cada padrão, cargo mais alto primeiro.
    const all = [...guild.roles.cache.values()]
        .filter(role => role.id !== guild.id);
    const found = [];
    for (const pattern of patterns) {
        const matches = all
            .filter(role => pattern.test(normalize(role.name))
                && !found.some(item => item.id === role.id))
            .sort((a, b) => b.position - a.position);
        found.push(...matches);
    }
    return found;
}

function assignable(role, me) {
    return role && !role.managed
        && role.position < me.roles.highest.position;
}

function logUnassignable(label, candidates, me) {
    for (const role of candidates) {
        const reason = role.managed
            ? 'é cargo gerenciado/integração'
            : `está na posição ${role.position}, na mesma altura ou `
                + `acima do topo do Gael (posição `
                + `${me.roles.highest.position}, cargo `
                + `"${me.roles.highest.name}")`;
        console.error('[CARGOS] não devolvi', label + ': cargo',
            `"${role.name}"`, reason,
            '— hierarquia do Discord impede o Gael de atribuir.');
    }
}

// Procura um cargo pelo nome (busca ampla, normalizada). Se não
// existir e createSpec for dado, cria. Se existir mas estiver
// acima/igual ao topo do Gael, loga nome e posições e devolve null
// (sem fingir sucesso e sem criar duplicado).
async function ensureNamedRole(guild, me, {
    label, patterns, createSpec = null, logPrefix = '[CARGOS]'
}) {
    return withRoleLock(async () => {
        await guild.roles.fetch().catch(() => null);
        const candidates = matchingRoles(guild, patterns);
        const role = candidates.find(item => assignable(item, me));
        if (role) return role;
        if (candidates.length) {
            if (logPrefix === '[CARGOS]') {
                logUnassignable(label, candidates, me);
            } else {
                for (const item of candidates) {
                    console.error(logPrefix, 'cargo', `"${item.name}"`,
                        'posição', item.position,
                        'não atribuível pelo Gael (topo posição',
                        me.roles.highest.position + ')');
                }
            }
            return null;
        }
        if (!createSpec) {
            console.error(logPrefix, 'cargo', label,
                'não encontrado no servidor e não será criado.');
            return null;
        }
        try {
            const created = await guild.roles.create({
                name: createSpec.name,
                color: createSpec.color,
                hoist: false,
                mentionable: false,
                reason: createSpec.reason
                    || 'Cargo criado pelo Gael'
            });
            console.log(logPrefix, 'cargo criado:', created.name,
                '(posição', created.position + ')');
            return created;
        } catch (error) {
            console.error(logPrefix, 'falha ao criar cargo',
                createSpec.name + ':', error.message);
            return null;
        }
    });
}

const SALABIM_ROLES = [
    {
        label: 'adm',
        patterns: [/\badm(inistrador|inistradora|inistracao)?\b/, /adm/],
        createSpec: null // adm não se cria: só devolve se existir
    },
    {
        label: 'Top 3',
        patterns: [/\btop ?3\b/],
        createSpec: null // quem cria é a sincronização do rank
    },
    {
        label: 'fidelis',
        patterns: [/fidelis/, /fidelidade/],
        createSpec: {
            name: 'fidelis',
            color: 0xC0A062,
            reason: 'Cargo fidelis do salabim, recriado pelo Gael'
        }
    },
    {
        label: 'Emblemático',
        patterns: [/emblematico/, /emblem/],
        createSpec: {
            name: 'Emblemático',
            color: 0x00D4FF,
            reason: 'Cargo Emblemático do 2º lugar do rank de call'
        }
    }
];

async function restore(rawMember) {
    if (rawMember.guild.id !== LEGATUM_ID) return;
    if (!TRACKED.includes(rawMember.id)) return;
    const guild = rawMember.guild;
    const member = await freshMember(rawMember);
    const me = guild.members.me
        ?? await guild.members.fetchMe().catch(() => null);
    if (!me?.permissions?.has('ManageRoles')) {
        console.error('[CARGOS] sem Gerenciar cargos em', guild.name,
            '— nada devolvido para',
            member.user?.username ?? member.id);
        return;
    }
    await guild.roles.fetch().catch(() => null);
    const wanted = new Map();
    const saved = loadStmt.get(guild.id, member.id);
    if (saved) {
        let savedIds = [];
        try { savedIds = JSON.parse(saved.role_ids); } catch { savedIds = []; }
        for (const roleId of savedIds) {
            const role = guild.roles.cache.get(roleId);
            if (!role) {
                console.error('[CARGOS] cargo salvo', roleId,
                    'não existe mais no servidor; ignorado.');
            } else if (!assignable(role, me)) {
                logUnassignable(`"${role.name}" (salvo)`, [role], me);
            } else {
                wanted.set(role.id, role);
            }
        }
    }
    if (member.id === SALABIM_ID) {
        for (const spec of SALABIM_ROLES) {
            const role = await ensureNamedRole(guild, me, spec);
            if (role) wanted.set(role.id, role);
        }
        console.log('[CARGOS] salabim: topo do Gael posição',
            me.roles.highest.position,
            `("${me.roles.highest.name}")`,
            '| cargos atuais:', [...member.roles.cache.values()]
                .map(role => role.name).join(', ') || 'nenhum');
    }
    // Um a um, com log individual: uma falha não derruba os outros.
    let returned = 0;
    for (const role of wanted.values()) {
        if (member.roles.cache.has(role.id)) {
            console.log('[CARGOS] já tem:', role.name, '—',
                member.user?.username ?? member.id);
            continue;
        }
        try {
            await member.roles.add(role,
                'Gael devolvendo os cargos antigos');
            returned += 1;
            console.log('[CARGOS] devolvido:', role.name, 'para',
                member.user?.username ?? member.id);
        } catch (error) {
            console.error('[CARGOS] falha ao devolver', role.name,
                'para', member.user?.username ?? member.id + ':',
                error.message);
        }
    }
    if (!returned) {
        console.log('[CARGOS] nada novo devolvido para',
            member.user?.username ?? member.id);
    }
}

function registerRoles(client) {
    client.on('guildMemberRemove', member => {
        // Saiu do servidor: fetch não funciona mais; usa o evento
        // (união protege o que já estava salvo).
        snapshot(member, { fetch: false }).catch(error =>
            console.error('[CARGOS]', error.message));
    });
    client.on('guildMemberAdd', member => {
        restore(member).catch(error =>
            console.error('[CARGOS]', error.message));
    });
    client.on('guildMemberUpdate', (oldMember, newMember) => {
        snapshot(newMember).catch(error =>
            console.error('[CARGOS]', error.message));
    });
    client.once('clientReady', async () => {
        // Se salabim/mimas já estiverem no servidor quando o bot
        // liga (voltaram com ele offline), devolve os cargos agora.
        const guild = client.guilds.cache.get(LEGATUM_ID);
        if (guild) {
            for (const userId of TRACKED) {
                const member = await guild.members
                    .fetch({ user: userId, force: true })
                    .catch(() => null);
                if (member) await restore(member).catch(error =>
                    console.error('[CARGOS]', error.message));
            }
        }
        snapshotTracked(client).catch(() => {});
        setInterval(() => snapshotTracked(client).catch(() => {}),
            10 * 60 * 1000);
    });
}

module.exports = { registerRoles, ensureNamedRole, normalize };
