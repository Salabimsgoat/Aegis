const Database = require('better-sqlite3');
const fs = require('fs');
const path = require('path');

// DATABASE_PATH permite apontar para um volume/pasta persistente na
// hospedagem (ex.: /data/gael.db). Sem a variável, mantém o padrão antigo.
const databasePath = process.env.DATABASE_PATH || 'data/gael.db';

if (databasePath !== ':memory:') {
    fs.mkdirSync(path.dirname(path.resolve(databasePath)), { recursive: true });
}

const db = new Database(databasePath);

db.pragma('journal_mode = WAL');
db.pragma('busy_timeout = 5000');

db.exec(`
    CREATE TABLE IF NOT EXISTS voice_stats (
        guild_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        total_seconds INTEGER DEFAULT 0,
        PRIMARY KEY (guild_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS allowed_channels (
        guild_id TEXT NOT NULL,
        channel_id TEXT NOT NULL,
        PRIMARY KEY (guild_id, channel_id)
    );

    CREATE TABLE IF NOT EXISTS voice_optin (
        guild_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        PRIMARY KEY (guild_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS voice_settings (
        guild_id TEXT PRIMARY KEY,
        auto_enabled INTEGER DEFAULT 0,
        authorized_by TEXT,
        authorized_at INTEGER
    );

    CREATE TABLE IF NOT EXISTS voice_optout (
        guild_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        PRIMARY KEY (guild_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS voice_daily (
        guild_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        day TEXT NOT NULL,
        seconds INTEGER DEFAULT 0,
        PRIMARY KEY (guild_id, user_id, day)
    );

    CREATE TABLE IF NOT EXISTS rank_boards (
        guild_id TEXT PRIMARY KEY,
        channel_id TEXT NOT NULL,
        message_id TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS log_links (
        guild_id TEXT PRIMARY KEY,
        destination_id TEXT NOT NULL,
        enabled INTEGER DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS audit_settings (
        guild_id TEXT PRIMARY KEY,
        channel_id TEXT NOT NULL,
        voice_enabled INTEGER DEFAULT 0,
        moderation_enabled INTEGER DEFAULT 0,
        authorized_by TEXT NOT NULL,
        authorized_at INTEGER NOT NULL,
        enabled INTEGER DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS audit_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id TEXT NOT NULL,
        category TEXT NOT NULL,
        event TEXT NOT NULL,
        actor_id TEXT,
        target_id TEXT,
        channel_id TEXT,
        summary TEXT NOT NULL,
        metadata TEXT,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS audit_events_expires
        ON audit_events (expires_at);
    CREATE INDEX IF NOT EXISTS audit_events_guild_created
        ON audit_events (guild_id, created_at);
`);

// Migração compatível: bancos criados pela versão anterior não têm as
// colunas por categoria. Adiciona as que faltarem sem apagar nada.
const auditColumns = {
    members_enabled: 'INTEGER DEFAULT 0',
    messages_enabled: 'INTEGER DEFAULT 0',
    channels_enabled: 'INTEGER DEFAULT 0',
    roles_enabled: 'INTEGER DEFAULT 0',
    reports_enabled: 'INTEGER DEFAULT 0',
    retention_days: 'INTEGER DEFAULT 30'
};

const existingColumns = new Set(
    db.pragma('table_info(audit_settings)').map(column => column.name)
);

for (const [name, definition] of Object.entries(auditColumns)) {
    if (!existingColumns.has(name)) {
        db.exec(`ALTER TABLE audit_settings ADD COLUMN ${name} ${definition}`);
        if (name === 'members_enabled') {
            // O antigo toggle "moderacao" cobria eventos de membros.
            db.exec(`
                UPDATE audit_settings
                SET members_enabled = moderation_enabled
            `);
        }
    }
}


// Correção única de tempos do rank pedida pelo administrador Yuri em
// 2026-12-20: antes de o rank funcionar, a galera já estava em call.
// Tempos reais informados por ele (com provas dos logs da Aurora):
// trio misty/sa(i)s minerais/retromatico = 3h20; duo salabim/mimas
// = 27h26, medidos às 13:09 -03. Aplica uma vez só (marcador abaixo)
// e soma o tempo decorrido desde a medição, pois seguiam em call.
db.exec(`
    CREATE TABLE IF NOT EXISTS rank_corrections (
        id TEXT PRIMARY KEY,
        applied_at INTEGER NOT NULL
    );
`);
const correctionId = 'tempos-reais-2026-12-20';
if (!db.prepare('SELECT 1 FROM rank_corrections WHERE id = ?')
    .get(correctionId)) {
    const guildId = '1583160981956202627';
    const measuredAt = 1797782956; // 2026-12-20 13:09:16 -03
    const elapsed = Math.min(
        Math.max(Math.floor(Date.now() / 1000) - measuredAt, 0),
        24 * 3600
    );
    const targets = [
        ['1524775374809202819', 27 * 3600 + 26 * 60], // salabim
        ['1509917907822317702', 27 * 3600 + 26 * 60], // mimas
        ['1560841046298984559', 3 * 3600 + 20 * 60],  // misty
        ['1546957428413694024', 3 * 3600 + 20 * 60],  // sa(i)s minerais
        ['523489832794587138', 3 * 3600 + 20 * 60]    // retromatico
    ];
    const setTotal = db.prepare(`
        INSERT INTO voice_stats (guild_id, user_id, total_seconds)
        VALUES (?, ?, ?)
        ON CONFLICT(guild_id, user_id)
        DO UPDATE SET total_seconds = excluded.total_seconds
    `);
    db.transaction(() => {
        for (const [userId, seconds] of targets) {
            setTotal.run(guildId, userId, seconds + elapsed);
        }
        db.prepare('INSERT INTO rank_corrections VALUES (?, ?)')
            .run(correctionId, Date.now());
    })();
    console.log('[OK] Tempos reais do rank aplicados (correção única).');
}

module.exports = db;
