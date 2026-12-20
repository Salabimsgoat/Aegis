const db = require('./database');
const { logVoiceTransition } = require('./audit/voice');
const { todaySaoPaulo } = require('./rankcard');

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

const saveDaily = db.prepare(`
    INSERT INTO voice_daily (guild_id, user_id, day, seconds)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(guild_id, user_id, day)
    DO UPDATE SET seconds = seconds + excluded.seconds
`);

const allowedChannel = db.prepare(`
    SELECT 1 FROM allowed_channels
    WHERE guild_id = ? AND channel_id = ?
`);

const optedIn = db.prepare(`
    SELECT 1 FROM voice_optin
    WHERE guild_id = ? AND user_id = ?
`);

const optedOut = db.prepare(`
    SELECT 1 FROM voice_optout
    WHERE guild_id = ? AND user_id = ?
`);

const autoSetting = db.prepare(`
    SELECT auto_enabled FROM voice_settings WHERE guild_id = ?
`);

function autoEnabled(guildId) {
    return Boolean(autoSetting.get(guildId)?.auto_enabled);
}

// Ranking: com o modo automático ligado por um administrador, conta
// todo mundo (menos bots e quem deu /sairranking) em qualquer canal
// de voz. Sem ele, vale o modo voluntário antigo (/participar +
// canais autorizados). A auditoria de voz continua só voluntária,
// para não duplicar os logs que já existem no servidor.
function eligible(state, forAudit = false) {
    if (!state?.channelId || !state.member) return false;
    if (state.member.user.bot) return false;
    if (optedOut.get(state.guild.id, state.id)) return false;

    if (!forAudit && autoEnabled(state.guild.id)) return true;

    return Boolean(
        allowedChannel.get(state.guild.id, state.channelId) &&
        optedIn.get(state.guild.id, state.id)
    );
}

function newSession(state, announced) {
    return {
        guildId: state.guild.id,
        userId: state.id,
        channelId: state.channelId,
        // start = último flush para voice_stats; joinedAt = início da
        // sessão neste canal, para a duração no log de auditoria.
        start: Date.now(),
        joinedAt: Date.now(),
        announced
    };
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
        saveDaily.run(
            session.guildId,
            session.userId,
            todaySaoPaulo(),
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
                // Já estava no canal quando o bot ligou: conta para o
                // ranking, mas não gera log de "entrada" retroativo.
                sessions.set(key, newSession(state, false));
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
            const session = sessions.get(key);
            const wasEligible = eligible(oldState);
            const isEligible = eligible(newState);
            const wasAudit = eligible(oldState, true);
            const isAudit = eligible(newState, true);
            const durationSeconds = session
                ? (Date.now() - session.joinedAt) / 1000
                : null;

            flushSession(key, oldState);
            sessions.delete(key);

            if (isEligible) {
                sessions.set(key, newSession(newState, true));
            }

            // Log de auditoria só de participantes voluntários em
            // canais autorizados (mesma elegibilidade do ranking).
            if (wasAudit || isAudit) {
                logVoiceTransition(client, {
                    guild: newState.guild,
                    userId: newState.id,
                    userTag: newState.member?.user?.tag
                        ?? oldState.member?.user?.tag,
                    fromChannel: wasAudit ? oldState.channel : null,
                    toChannel: isAudit ? newState.channel : null,
                    durationSeconds: wasAudit ? durationSeconds : null
                }).catch(error =>
                    console.error('[AUDIT:voice]', error.message)
                );
            }
        } catch (error) {
            console.error('[VOICE]', error.message);
        }
    });
}

// Segundos da sessão atual ainda não gravados, para o /rank mostrar
// o tempo ao vivo sem esperar o salvamento de 1 em 1 minuto.
function liveSeconds(guildId) {
    const totals = new Map();
    const now = Date.now();
    for (const session of sessions.values()) {
        if (session.guildId !== guildId) continue;
        const seconds = Math.max(0, Math.floor((now - session.start) / 1000));
        totals.set(session.userId, (totals.get(session.userId) ?? 0) + seconds);
    }
    return totals;
}

function stopVoice(client) {
    if (timer) clearInterval(timer);

    timer = null;

    syncSessions(client);
    sessions.clear();
}

module.exports = {
    registerVoice,
    stopVoice,
    syncSessions,
    autoEnabled,
    eligible,
    liveSeconds
};
