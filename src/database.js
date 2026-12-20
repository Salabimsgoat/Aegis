const Database = require('better-sqlite3');
const fs = require('fs');

fs.mkdirSync('data', { recursive: true });

const db = new Database('data/gael.db');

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
`);

module.exports = db;