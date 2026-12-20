const db = require('./database');

const sessions = new Map();
const SAVE_INTERVAL = 60 * 1000;

let timer = null;

const saveTime = db.prepare(`
    INSERT INTO voice_stats
        (guild_id, user_id, total_seconds)
    VALUES (?, ?, ?)
    ON CONFLICT(guild_id, user_id)
    DO UPDATE SET
        total_seconds = total_seconds + excluded.total_seconds
`);

const allowedChannel = db.prepare(`
    SELECT 1 FROM allowed_channels
    WHERE guild_id = ? AND channel_id = ?
`);

const optedIn = db.prepare(`
    SELECT 1 FROM voice_optin
    WHERE guild_id = ? AND user_id = ?
`);

function eligible(state) {
    if (!state?.channelId || !state.member) return false;
    if (state.member.user.bot) return false;

    return Boolean(
        allowedChannel.get(state.guild.id, state.channelId) &&
        optedIn.get(state.guild.id, state.id)
    );
}

function flushSession(key, state) {
    const session = sessions.get(key);

    if (!session) return;

    if (!eligible(state)) {
        sessions.delete(key);
        return;
    }

    const now = Date.now();
    const seconds = Math.floor(
        (now - session.start) / 1000
    );

    if (seconds > 0) {
        saveTime.run(
            session.guildId,
            session.userId,
            seconds
        );

        session.start += seconds * 1000;
    }
}

function syncSessions(client) {
    for (const guild of client.guilds.cache.values()) {
        for (const state of guild.voiceStates.cache.values()) {
            const key = `${guild.id}:${state.id}`;

            if (!eligible(state)) {
                sessions.delete(key);
                continue;
            }

            if (!sessions.has(key)) {
                sessions.set(key, {
                    guildId: guild.id,
                    userId: state.id,
                    start: Date.now()
                });
            }
        }
    }

    for (const [key, session] of sessions) {
        const guild = client.guilds.cache.get(
            session.guildId
        );

        const state = guild?.voiceStates.cache.get(
            session.userId
        );

        flushSession(key, state);
    }
}

function registerVoice(client) {
    client.once('clientReady', () => {
        syncSessions(client);

        timer = setInterval(() => {
            try {
                syncSessions(client);
            } catch (error) {
                console.error('[VOICE]', error.message);
            }
        }, SAVE_INTERVAL);

        console.log('[OK] Estatísticas de voz iniciadas.');
    });

    client.on('voiceStateUpdate', (oldState, newState) => {
        if (oldState.channelId === newState.channelId) {
            return;
        }

        try {
            const key = `${newState.guild.id}:${newState.id}`;

            flushSession(key, oldState);
            sessions.delete(key);

            if (eligible(newState)) {
                sessions.set(key, {
                    guildId: newState.guild.id,
                    userId: newState.id,
                    start: Date.now()
                });
            }
        } catch (error) {
            console.error('[VOICE]', error.message);
        }
    });
}

function stopVoice(client) {
    if (timer) clearInterval(timer);

    timer = null;

    syncSessions(client);
    sessions.clear();
}

module.exports = {
    registerVoice,
    stopVoice
};