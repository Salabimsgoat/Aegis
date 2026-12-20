// Música na call: busca automática no YouTube ou link direto
// (YouTube, SoundCloud e outros suportados pelo yt-dlp), fila,
// controles e ponte de estado/controle com o dashboard do painel.
const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');
const {
    joinVoiceChannel,
    createAudioPlayer,
    createAudioResource,
    AudioPlayerStatus,
    VoiceConnectionStatus,
    entersState,
    StreamType
} = require('@discordjs/voice');
const {
    EmbedBuilder,
    StringSelectMenuBuilder,
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    ModalBuilder,
    ActivityType,
    TextInputBuilder,
    TextInputStyle
} = require('discord.js');

const DATA_DIR = path.join(__dirname, '..', 'data');
const YTDLP_PATH = path.join(DATA_DIR, 'bin', 'yt-dlp');
const queues = new Map();
let clientRef = null;
let publishTimer = null;

function formatDuration(seconds) {
    if (!seconds) return 'ao vivo';
    const m = Math.floor(seconds / 60);
    const s = Math.floor(seconds % 60);
    return `${m}:${String(s).padStart(2, '0')}`;
}

let ytDlpReady = null;

function ytDlpTest() {
    return new Promise(resolve => {
        const tmpDir = path.join(DATA_DIR, 'tmp');
        fs.mkdirSync(tmpDir, { recursive: true });
        execFile(YTDLP_PATH, ['--version'],
            { timeout: 20000, env: { ...process.env, TMPDIR: tmpDir } },
            (error, stdout, stderr) => resolve({
                ok: !error,
                detail: String(stderr || error?.message || '').trim()
                    .split('\n').slice(-2).join(' ')
            }));
    });
}

async function downloadYtDlpVariant(asset) {
    fs.mkdirSync(path.dirname(YTDLP_PATH), { recursive: true });
    const response = await fetch(
        `https://github.com/yt-dlp/yt-dlp/releases/latest/download/${asset}`);
    if (!response.ok) throw new Error(`download ${asset}: HTTP ${response.status}`);
    const tmp = `${YTDLP_PATH}.tmp`;
    fs.writeFileSync(tmp, Buffer.from(await response.arrayBuffer()));
    fs.chmodSync(tmp, 0o755);
    fs.renameSync(tmp, YTDLP_PATH);
}

async function ensureYtDlp(force = false) {
    if (ytDlpReady && !force) return ytDlpReady;
    ytDlpReady = (async () => {
        if (!force && fs.existsSync(YTDLP_PATH)
            && fs.statSync(YTDLP_PATH).size > 1024 * 1024) {
            const test = await ytDlpTest();
            if (test.ok) return YTDLP_PATH;
            console.error('[MUSIC] yt-dlp atual não executa:', test.detail);
        }
        const errors = [];
        for (const asset of ['yt-dlp_musllinux', 'yt-dlp_linux']) {
            try {
                await downloadYtDlpVariant(asset);
                const test = await ytDlpTest();
                if (test.ok) {
                    console.log('[MUSIC] yt-dlp ok:', asset);
                    return YTDLP_PATH;
                }
                errors.push(`${asset}: ${test.detail}`);
                console.error('[MUSIC] yt-dlp não executou:', asset, test.detail);
            } catch (error) {
                errors.push(`${asset}: ${error.message}`);
            }
        }
        throw new Error(`yt-dlp não executou (${errors.join(' | ')})`);
    })();
    ytDlpReady.catch(() => { ytDlpReady = null; });
    return ytDlpReady;
}

const FFMPEG_PATH = path.join(DATA_DIR, 'bin', 'ffmpeg');

async function ensureFfmpeg() {
    if (fs.existsSync(FFMPEG_PATH)) return FFMPEG_PATH;
    try {
        const bundled = require('ffmpeg-static');
        if (bundled && fs.existsSync(bundled)) return bundled;
    } catch { /* baixa abaixo */ }
    // O npm da hospedagem bloqueia o script que baixa o ffmpeg,
    // então o próprio bot baixa o binário na primeira música.
    fs.mkdirSync(path.dirname(FFMPEG_PATH), { recursive: true });
    const response = await fetch(
        'https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/ffmpeg-linux-x64.gz');
    if (!response.ok) throw new Error('Não consegui baixar o ffmpeg.');
    const zlib = require('zlib');
    const buffer = zlib.gunzipSync(Buffer.from(await response.arrayBuffer()));
    fs.writeFileSync(FFMPEG_PATH, buffer);
    fs.chmodSync(FFMPEG_PATH, 0o755);
    return FFMPEG_PATH;
}

function runYtDlp(args, timeoutMs = 45000) {
    return new Promise(async (resolve, reject) => {
        const bin = await ensureYtDlp().catch(reject);
        if (!bin) return;
        execFile(bin, args, { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, env: { ...process.env, TMPDIR: path.join(DATA_DIR, 'tmp') } },
            async (error, stdout, stderr) => {
                if (error?.code === 'ENOENT') {
                    // Binário sumiu/corrompeu: baixa de novo e tenta 1x.
                    try {
                        const fresh = await ensureYtDlp(true);
                        execFile(fresh, args,
                            { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, env: { ...process.env, TMPDIR: path.join(DATA_DIR, 'tmp') } },
                            (retryError, retryStdout, retryStderr) => {
                                if (retryError) {
                                    reject(new Error(String(
                                        retryStderr || retryError.message)
                                        .split('\n').filter(Boolean)
                                        .slice(-1)[0] || 'busca falhou'));
                                } else resolve(retryStdout);
                            });
                    } catch (downloadError) {
                        reject(downloadError);
                    }
                    return;
                }
                if (error) {
                    const detail = String(stderr || error.message)
                        .split('\n').filter(Boolean).slice(-1)[0] || '';
                    reject(new Error(detail.replace(/^ERROR:\s*/, '')));
                } else resolve(stdout);
            });
    });
}

const searchResultCache = new Map();

function parseDurationText(text) {
    if (!text) return 0;
    return text.split(':').reduce((acc, part) => acc * 60 + Number(part), 0);
}

// Busca direto na página de resultados do YouTube: ~1s, sem abrir o
// yt-dlp (que demora segundos só para iniciar na hospedagem).
async function searchTracks(query) {
    const key = query.trim().toLowerCase();
    const cached = searchResultCache.get(key);
    if (cached && Date.now() - cached.at < 5 * 60 * 1000) {
        return cached.results;
    }
    let results = [];
    try {
        const response = await fetch(
            'https://www.youtube.com/results?search_query='
            + encodeURIComponent(query),
            { headers: {
                'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
                'accept-language': 'pt-BR,pt;q=0.9'
            } });
        const html = await response.text();
        const match = html.match(/var ytInitialData = (\{.*?\});<\/script>/s);
        if (match) {
            const data = JSON.parse(match[1]);
            const seen = new Set();
            const walk = node => {
                if (!node || typeof node !== 'object' || results.length >= 12) return;
                const video = node.videoRenderer;
                if (video?.videoId && !seen.has(video.videoId)) {
                    seen.add(video.videoId);
                    results.push({
                        title: video.title?.runs?.map(r => r.text).join('')
                            || 'Sem título',
                        url: `https://www.youtube.com/watch?v=${video.videoId}`,
                        duration: parseDurationText(
                            video.lengthText?.simpleText),
                        uploader: video.ownerText?.runs?.[0]?.text || '',
                        thumbnail:
                            `https://i.ytimg.com/vi/${video.videoId}/hqdefault.jpg`
                    });
                }
                for (const value of Object.values(node)) walk(value);
            };
            walk(data);
        }
    } catch (error) {
        console.error('[MUSIC] busca rápida falhou:', error.message);
    }
    if (!results.length) {
        const stdout = await runYtDlp([
            '--flat-playlist', '--no-warnings', '--no-playlist',
            '--socket-timeout', '10', '-j', `ytsearch12:${query}`
        ]);
        results = stdout.trim().split('\n').filter(Boolean).map(line => {
            const info = JSON.parse(line);
            return {
                title: info.title || 'Sem título',
                url: info.url?.startsWith('http')
                    ? info.url
                    : `https://www.youtube.com/watch?v=${info.id}`,
                duration: info.duration || 0,
                uploader: info.uploader || info.channel || '',
                thumbnail: info.thumbnails?.[0]?.url || null
            };
        });
    }
    searchResultCache.set(key, { at: Date.now(), results });
    if (searchResultCache.size > 100) {
        searchResultCache.delete(searchResultCache.keys().next().value);
    }
    return results;
}

async function resolveTrack(query, requestedBy) {
    const isUrl = /^https?:\/\//i.test(query);
    if (!isUrl) {
        const [first] = await searchTracks(query);
        if (!first) throw new Error('Nenhuma música encontrada.');
        return { ...first, requestedBy };
    }
    const videoId = query.match(
        /(?:youtube\.com\/(?:watch\?v=|shorts\/)|youtu\.be\/)([\w-]{11})/)?.[1];
    if (videoId) {
        try {
            const response = await fetch(
                'https://www.youtube.com/oembed?format=json&url='
                + encodeURIComponent(
                    `https://www.youtube.com/watch?v=${videoId}`));
            if (response.ok) {
                const info = await response.json();
                return {
                    title: info.title || 'Sem título',
                    url: `https://www.youtube.com/watch?v=${videoId}`,
                    duration: 0,
                    thumbnail: info.thumbnail_url
                        || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
                    uploader: info.author_name || '',
                    requestedBy
                };
            }
        } catch { /* cai para o yt-dlp abaixo */ }
    }
    const stdout = await runYtDlp([
        '--no-playlist', '--no-warnings', '-j', query
    ]);
    const info = JSON.parse(stdout.trim().split('\n')[0]);
    return {
        title: info.title || 'Sem título',
        url: info.webpage_url || query,
        duration: info.duration || 0,
        thumbnail: info.thumbnail || null,
        uploader: info.uploader || info.channel || '',
        requestedBy
    };
}

const streamUrlCache = new Map();

async function streamUrlFor(url) {
    const cached = streamUrlCache.get(url);
    if (cached && Date.now() - cached.at < 30 * 60 * 1000) {
        return cached.streamUrl;
    }
    const stdout = await runYtDlp([
        '--no-playlist', '--no-warnings',
        '-f', 'bestaudio[ext=m4a]/bestaudio/best', '-g', url
    ], 30000);
    const streamUrl = stdout.trim().split('\n')[0];
    if (!streamUrl?.startsWith('http')) throw new Error('sem URL de stream');
    streamUrlCache.set(url, { at: Date.now(), streamUrl });
    if (streamUrlCache.size > 50) {
        streamUrlCache.delete(streamUrlCache.keys().next().value);
    }
    return streamUrl;
}

function getQueue(guildId) {
    if (!queues.has(guildId)) {
        const player = createAudioPlayer();
        const queue = {
            guildId,
            tracks: [],
            current: null,
            connection: null,
            player,
            volume: 0.8,
            paused: false,
            loop: false,
            textChannelId: null,
            voiceChannelId: null,
            startedAt: null,
            idleTimer: null,
            processes: []
        };
        player.on(AudioPlayerStatus.Idle, () => {
            const playedMs = queue.startedAt
                ? Date.now() - queue.startedAt : Infinity;
            if (queue.current && playedMs < 8000
                && queue.forcePipe !== queue.current.url) {
                console.error('[MUSIC] stream acabou cedo, fallback pipe');
                queue.forcePipe = queue.current.url;
                queue.tracks.unshift(queue.current);
                queue.current = null;
            }
            playNext(queue);
        });
        player.on('error', error => {
            console.error('[MUSIC]', error.message);
            playNext(queue);
        });
        queues.set(guildId, queue);
    }
    return queues.get(guildId);
}

function killProcesses(queue) {
    for (const proc of queue.processes) {
        try { proc.kill('SIGKILL'); } catch { /* já morreu */ }
    }
    queue.processes = [];
}

async function playNext(queue) {
    killProcesses(queue);
    if (queue.loop && queue.current && !queue.stopping) {
        queue.tracks.unshift(queue.current);
    }
    queue.stopping = false;
    queue.current = queue.tracks.shift() || null;
    queue.paused = false;
    if (!queue.current) {
        queue.startedAt = null;
        scheduleIdleDisconnect(queue);
        publishState();
        return;
    }
    clearTimeout(queue.idleTimer);
    try {
        const ffmpegPath = await ensureFfmpeg();
        const streamUrl = queue.forcePipe === queue.current.url
            ? null
            : await streamUrlFor(queue.current.url).catch(() => null);
        let ffmpeg;
        if (streamUrl) {
            // ffmpeg lê direto da URL: sem baixar pelo yt-dlp no meio.
            ffmpeg = spawn(ffmpegPath, [
                '-user_agent', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
                '-reconnect', '1', '-reconnect_streamed', '1',
                '-reconnect_delay_max', '5',
                '-probesize', '1M', '-analyzeduration', '1000000',
                '-i', streamUrl, '-loglevel', 'error',
                '-f', 's16le', '-ar', '48000', '-ac', '2', 'pipe:1'
            ], { stdio: ['ignore', 'pipe', 'pipe'] });
            queue.processes = [ffmpeg];
        } else {
            const bin = await ensureYtDlp();
            const ytdlp = spawn(bin, [
                '--no-playlist', '--no-warnings',
                '-f', 'bestaudio/best', '-o', '-', queue.current.url
            ], { stdio: ['ignore', 'pipe', 'ignore'] });
            ffmpeg = spawn(ffmpegPath, [
                '-probesize', '1M', '-analyzeduration', '1000000',
                '-i', 'pipe:0', '-loglevel', 'error',
                '-f', 's16le', '-ar', '48000', '-ac', '2', 'pipe:1'
            ], { stdio: ['pipe', 'pipe', 'pipe'] });
            ytdlp.stdout.pipe(ffmpeg.stdin);
            ffmpeg.stdin.on('error', () => {});
            queue.processes = [ytdlp, ffmpeg];
        }
        // Prefetch da próxima da fila enquanto esta toca.
        if (queue.tracks[0]) {
            streamUrlFor(queue.tracks[0].url).catch(() => {});
        }
        let ffmpegError = '';
        ffmpeg.stderr.on('data', chunk => {
            ffmpegError = (ffmpegError + chunk).slice(-500);
        });
        const trackUrl = queue.current.url;
        let gotAudio = false;
        ffmpeg.stdout.once('data', () => { gotAudio = true; });
        // Se não sair som em 10s, tenta de novo pelo caminho antigo
        // (yt-dlp baixando e repassando), uma única vez por música.
        const watchdog = setTimeout(() => {
            if (!gotAudio && queue.current?.url === trackUrl
                && queue.forcePipe !== trackUrl) {
                console.error('[MUSIC] sem áudio, fallback pipe:',
                    ffmpegError.trim().split('\n').slice(-1)[0] || '');
                queue.forcePipe = trackUrl;
                queue.tracks.unshift(queue.current);
                queue.current = null;
                playNext(queue);
            }
        }, 10000);
        watchdog.unref?.();
        ffmpeg.on('close', code => {
            if (code && ffmpegError) {
                console.error('[MUSIC] ffmpeg saiu', code,
                    ffmpegError.trim().split('\n').slice(-1)[0]);
            }
        });
        const resource = createAudioResource(ffmpeg.stdout, {
            inputType: StreamType.Raw,
            inlineVolume: true
        });
        resource.volume.setVolume(queue.volume);
        queue.resource = resource;
        queue.startedAt = Date.now();
        queue.player.play(resource);
    } catch (error) {
        console.error('[MUSIC]', error.message);
        queue.current = null;
        playNext(queue);
        return;
    }
    publishState();
}

function scheduleIdleDisconnect(queue) {
    clearTimeout(queue.idleTimer);
    queue.idleTimer = setTimeout(() => {
        if (!queue.current && queue.connection) {
            queue.connection.destroy();
            queue.connection = null;
            queue.voiceChannelId = null;
            publishState();
        }
    }, 5 * 60 * 1000);
}

async function enqueue(guild, voiceChannel, textChannel, query, requestedBy) {
    const track = await resolveTrack(query, requestedBy);
    const queue = getQueue(guild.id);
    queue.textChannelId = textChannel?.id ?? queue.textChannelId;
    if (!queue.connection) {
        queue.connection = joinVoiceChannel({
            channelId: voiceChannel.id,
            guildId: guild.id,
            adapterCreator: guild.voiceAdapterCreator,
            selfDeaf: true
        });
        queue.voiceChannelId = voiceChannel.id;
        queue.connection.subscribe(queue.player);
        queue.connection.on(VoiceConnectionStatus.Disconnected, async () => {
            try {
                await Promise.race([
                    entersState(queue.connection,
                        VoiceConnectionStatus.Signalling, 5000),
                    entersState(queue.connection,
                        VoiceConnectionStatus.Connecting, 5000)
                ]);
            } catch {
                queue.connection?.destroy();
                queue.connection = null;
                queue.voiceChannelId = null;
                publishState();
            }
        });
    }
    queue.tracks.push(track);
    if (!queue.current) await playNext(queue);
    else publishState();
    return { track, position: queue.current === track ? 0 : queue.tracks.length };
}

function skip(guildId) {
    const queue = getQueue(guildId);
    if (!queue.current) return false;
    queue.player.stop(true);
    return true;
}

function pause(guildId) {
    const queue = getQueue(guildId);
    if (!queue.current) return false;
    queue.paused = queue.player.pause();
    publishState();
    return queue.paused;
}

function resume(guildId) {
    const queue = getQueue(guildId);
    queue.paused = !queue.player.unpause();
    publishState();
    return !queue.paused;
}

function stop(guildId) {
    const queue = getQueue(guildId);
    queue.stopping = true;
    queue.tracks = [];
    queue.current = null;
    killProcesses(queue);
    queue.player.stop(true);
    queue.connection?.destroy();
    queue.connection = null;
    queue.voiceChannelId = null;
    publishState();
}

function removeTrack(guildId, index) {
    const queue = getQueue(guildId);
    if (index < 0 || index >= queue.tracks.length) return false;
    queue.tracks.splice(index, 1);
    publishState();
    return true;
}

function toggleLoop(guildId) {
    const queue = getQueue(guildId);
    queue.loop = !queue.loop;
    publishState();
    return queue.loop;
}

function setVolume(guildId, percent) {
    const queue = getQueue(guildId);
    queue.volume = Math.min(1.5, Math.max(0, percent / 100));
    queue.resource?.volume?.setVolume(queue.volume);
    publishState();
    return Math.round(queue.volume * 100);
}

function stateSnapshot() {
    return [...queues.values()].map(queue => ({
        guildId: queue.guildId,
        voiceChannelId: queue.voiceChannelId,
        paused: queue.paused,
        loop: queue.loop,
        volume: Math.round(queue.volume * 100),
        startedAt: queue.startedAt,
        current: queue.current,
        queue: queue.tracks.slice(0, 20)
    }));
}

// Ponte com o dashboard: o estado vai numa mensagem editável no canal
// de relatórios do Aegis; o painel lê essa mensagem e manda comandos
// de controle pelo mesmo canal (com o token do bot).
const STATE_MARKER = 'GAEL_MUSIC_STATE';
const CONTROL_MARKER = 'GAEL_MUSIC_CONTROL';
let stateMessage = null;

// RPC do Gael: reproduzindo a música quando toca; senão, Trabalhando.
function updatePresence() {
    if (!clientRef?.user) return;
    const playing = [...queues.values()].find(q => q.current && !q.paused);
    const paused = [...queues.values()].find(q => q.current && q.paused);
    try {
        if (playing) {
            clientRef.user.setPresence({
                activities: [{
                    name: playing.current.title.slice(0, 128),
                    type: ActivityType.Listening
                }],
                status: 'online'
            });
        } else if (paused) {
            clientRef.user.setPresence({
                activities: [{
                    name: paused.current.title.slice(0, 128),
                    type: ActivityType.Listening
                }],
                status: 'idle'
            });
        } else {
            clientRef.user.setPresence({
                activities: [{
                    name: 'Trabalhando',
                    type: ActivityType.Custom,
                    state: '🛠️ Trabalhando • /painel'
                }],
                status: 'online'
            });
        }
    } catch { /* presença é cosmética */ }
}

async function publishState() {
    updatePresence();
    updateDashboards().catch(() => {});
    if (!clientRef) return;
    clearTimeout(publishTimer);
    publishTimer = setTimeout(async () => {
        try {
            const channelId = process.env.DESTINATION_CHANNEL_ID;
            if (!channelId) return;
            const channel = await clientRef.channels.fetch(channelId)
                .catch(() => null);
            if (!channel?.isTextBased()) return;
            const payload = `${STATE_MARKER}\n\`\`\`json\n`
                + `${JSON.stringify(stateSnapshot())}\n\`\`\``;
            if (!stateMessage) {
                const messages = await channel.messages.fetch({ limit: 50 });
                stateMessage = messages.find(m =>
                    m.author.id === clientRef.user.id
                    && m.content.startsWith(STATE_MARKER)) || null;
            }
            if (stateMessage) {
                await stateMessage.edit(payload).catch(async () => {
                    stateMessage = await channel.send(payload);
                });
            } else {
                stateMessage = await channel.send(payload);
            }
        } catch (error) {
            console.error('[MUSIC] estado:', error.message);
        }
    }, 800);
}

async function handleControlMessage(message) {
    if (!message.content.startsWith(CONTROL_MARKER)) return false;
    try {
        const command = JSON.parse(
            message.content.slice(CONTROL_MARKER.length).trim());
        const guild = clientRef.guilds.cache.get(command.guildId);
        if (!guild) return true;
        if (command.action === 'play' && command.query) {
            const voiceChannel = guild.channels.cache.get(command.voiceChannelId)
                || guild.channels.cache.find(c => c.isVoiceBased()
                    && c.members?.has(command.requestedBy));
            if (voiceChannel) {
                await enqueue(guild, voiceChannel, null,
                    command.query, command.requestedBy || 'dashboard');
            }
        } else if (command.action === 'skip') skip(command.guildId);
        else if (command.action === 'pause') pause(command.guildId);
        else if (command.action === 'resume') resume(command.guildId);
        else if (command.action === 'stop') stop(command.guildId);
        else if (command.action === 'remove') {
            removeTrack(command.guildId, Number(command.index) || 0);
        } else if (command.action === 'loop') toggleLoop(command.guildId);
        else if (command.action === 'volume') {
            setVolume(command.guildId, Number(command.volume) || 80);
        }
    } catch (error) {
        console.error('[MUSIC] controle:', error.message);
    }
    await message.delete().catch(() => {});
    publishState();
    return true;
}

function nowPlayingEmbed(guildId) {
    const queue = getQueue(guildId);
    if (!queue.current) return null;
    const embed = new EmbedBuilder()
        .setColor('#7B61FF')
        .setAuthor({ name: queue.paused ? '⏸ Pausado' : '🎵 Tocando agora' })
        .setTitle(queue.current.title)
        .setURL(queue.current.url)
        .addFields(
            { name: 'Duração', value: formatDuration(queue.current.duration), inline: true },
            { name: 'Pedido por', value: `<@${queue.current.requestedBy}>`, inline: true },
            { name: 'Na fila', value: String(queue.tracks.length), inline: true }
        );
    if (queue.current.thumbnail) embed.setThumbnail(queue.current.thumbnail);
    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('music:pause')
            .setLabel(queue.paused ? '▶ Continuar' : '⏸ Pausar')
            .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId('music:skip')
            .setLabel('⏭ Pular').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId('music:stop')
            .setLabel('⏹ Parar').setStyle(ButtonStyle.Danger)
    );
    const volumeRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('music:voldown')
            .setLabel('🔉 Volume -').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId('music:volup')
            .setLabel('🔊 Volume +').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId('music:loop')
            .setLabel(queue.loop ? '🔁 Repetir: ligado' : '🔁 Repetir')
            .setStyle(ButtonStyle.Secondary)
    );
    return { embeds: [embed], components: [row, volumeRow] };
}

async function handleButton(interaction) {
    if (!interaction.customId.startsWith('music:')) return false;
    const action = interaction.customId.split(':')[1];
    if (action === 'search') {
        const modal = new ModalBuilder()
            .setCustomId('music:search-modal')
            .setTitle('Buscar música');
        const input = new TextInputBuilder()
            .setCustomId('query')
            .setLabel('Nome da música ou link')
            .setPlaceholder('Ex.: Alan Walker Faded ou link do YouTube')
            .setStyle(TextInputStyle.Short)
            .setRequired(true);
        modal.addComponents(new ActionRowBuilder().addComponents(input));
        await interaction.showModal(modal);
        return true;
    }
    if (action === 'more') {
        const entry = searchCache.get(interaction.user.id);
        if (entry) {
            entry.offset = (entry.offset + 4) % entry.results.length;
            await interaction.update(searchPayload(interaction.user.id))
                .catch(() => {});
        }
        return true;
    }
    if (action === 'refresh') {
        await interaction.update(dashboardPayload(interaction.guildId))
            .catch(() => {});
        dashboards.set(interaction.guildId, interaction.message);
        return true;
    }
    if (action === 'pause') {
        const queue = getQueue(interaction.guildId);
        if (queue.paused) resume(interaction.guildId);
        else pause(interaction.guildId);
    } else if (action === 'skip') skip(interaction.guildId);
    else if (action === 'stop') stop(interaction.guildId);
    const isDashboard = dashboards.get(interaction.guildId)?.id
        === interaction.message.id;
    if (isDashboard) {
        await interaction.update(dashboardPayload(interaction.guildId))
            .catch(() => {});
    } else {
        const payload = nowPlayingEmbed(interaction.guildId);
        if (payload) await interaction.update(payload).catch(() => {});
        else {
            await interaction.update({
                content: '⏹ Música parada.', embeds: [], components: []
            }).catch(() => {});
        }
    }
    return true;
}

// Painel de música dentro do chat: mensagem com tocando agora, fila
// e botões; o botão de buscar abre um formulário no próprio Discord.
const dashboards = new Map();
const searchCache = new Map();

function searchPayload(userId) {
    const entry = searchCache.get(userId);
    const page = entry.results.slice(entry.offset, entry.offset + 4);
    const embed = new EmbedBuilder()
        .setColor('#7B61FF')
        .setTitle(`🔎 ${entry.query}`)
        .setDescription(page.map((track, index) =>
            `**${entry.offset + index + 1}.** ${track.title}\n`
            + `${track.uploader} • ${formatDuration(track.duration)}`
        ).join('\n\n'))
        .setFooter({ text: 'Escolhe a música abaixo ou aperta Outros resultados' });
    const select = new StringSelectMenuBuilder()
        .setCustomId('music:pick')
        .setPlaceholder('Escolher música')
        .addOptions(page.map((track, index) => ({
            label: track.title.slice(0, 100),
            description: `${track.uploader} • ${formatDuration(track.duration)}`.slice(0, 100),
            value: String(entry.offset + index)
        })));
    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('music:more')
            .setLabel('🔄 Outros resultados')
            .setStyle(ButtonStyle.Secondary)
    );
    return {
        embeds: [embed],
        components: [new ActionRowBuilder().addComponents(select), row]
    };
}

async function handleSelect(interaction) {
    if (interaction.customId !== 'music:pick') return false;
    const entry = searchCache.get(interaction.user.id);
    const track = entry?.results[Number(interaction.values[0])];
    const voiceChannel = interaction.member.voice?.channel;
    if (!track || !voiceChannel) {
        await interaction.reply({
            content: 'Entra numa call e busca de novo.',
            ephemeral: true
        });
        return true;
    }
    await interaction.deferUpdate();
    try {
        const { position } = await enqueue(
            interaction.guild, voiceChannel, interaction.channel,
            track.url, interaction.user.id);
        await interaction.editReply({
            content: position === 0
                ? `🎵 Tocando **${track.title}**`
                : `➕ **${track.title}** entrou na fila na posição ${position}.`,
            embeds: [], components: []
        });
    } catch (error) {
        await interaction.editReply({
            content: `Não consegui tocar: ${error.message}`,
            embeds: [], components: []
        });
    }
    updateDashboards().catch(() => {});
    return true;
}

function dashboardPayload(guildId) {
    const queue = getQueue(guildId);
    const embed = new EmbedBuilder()
        .setColor('#7B61FF')
        .setTitle('🎵 Gael Music')
        .setFooter({ text: 'Busque pelo nome ou cole o link • /tocar também funciona' });
    if (queue.current) {
        embed.setAuthor({
            name: queue.paused ? '⏸ Pausado' : '🎵 Tocando agora'
        });
        embed.setDescription(
            `**[${queue.current.title}](${queue.current.url})**\n`
            + `${queue.current.uploader} • ${formatDuration(queue.current.duration)}`
            + ` • volume ${Math.round(queue.volume * 100)}%`);
        if (queue.current.thumbnail) embed.setThumbnail(queue.current.thumbnail);
    } else {
        embed.setDescription('Nada tocando. Aperta **🔎 Buscar música**, entra numa call e escolhe o som.');
    }
    if (queue.tracks.length) {
        embed.addFields({
            name: 'Fila',
            value: queue.tracks.slice(0, 10).map((track, index) =>
                `${index + 1}. ${track.title} (${formatDuration(track.duration)})`
            ).join('\n').slice(0, 1024)
        });
    }
    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('music:search')
            .setLabel('🔎 Buscar música').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId('music:pause')
            .setLabel(queue.paused ? '▶ Continuar' : '⏸ Pausar')
            .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId('music:skip')
            .setLabel('⏭ Pular').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId('music:stop')
            .setLabel('⏹ Parar').setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId('music:refresh')
            .setLabel('🔄 Atualizar').setStyle(ButtonStyle.Secondary)
    );
    return { embeds: [embed], components: [row] };
}

async function openDashboard(interaction) {
    const message = await interaction.reply({
        ...dashboardPayload(interaction.guildId),
        fetchReply: true
    });
    dashboards.set(interaction.guildId, message);
    return message;
}

async function updateDashboards() {
    for (const [guildId, message] of dashboards) {
        await message.edit(dashboardPayload(guildId)).catch(() => {
            dashboards.delete(guildId);
        });
    }
}

async function handleModal(interaction) {
    if (interaction.customId !== 'music:search-modal') return false;
    const query = interaction.fields.getTextInputValue('query');
    const voiceChannel = interaction.member.voice?.channel;
    if (!voiceChannel) {
        await interaction.reply({
            content: 'Entra numa call primeiro, aí eu toco lá.',
            ephemeral: true
        });
        return true;
    }
    if (/^https?:\/\//i.test(query)) {
        await interaction.deferReply({ ephemeral: true });
        try {
            const { track, position } = await enqueue(
                interaction.guild, voiceChannel, interaction.channel,
                query, interaction.user.id);
            await interaction.editReply(position === 0
                ? `🎵 Tocando **${track.title}**`
                : `➕ **${track.title}** entrou na fila na posição ${position}.`);
        } catch (error) {
            await interaction.editReply(
                `Não consegui achar/tocar isso: ${error.message}`);
        }
        updateDashboards().catch(() => {});
        return true;
    }
    await interaction.deferReply({ ephemeral: true });
    try {
        const results = await searchTracks(query);
        if (!results.length) {
            await interaction.editReply('Nenhum resultado. Tenta outro nome.');
            return true;
        }
        searchCache.set(interaction.user.id, { query, results, offset: 0 });
        await interaction.editReply(searchPayload(interaction.user.id));
    } catch (error) {
        await interaction.editReply(`A busca falhou: ${error.message}`);
    }
    return true;
}

function registerMusic(client) {
    clientRef = client;
    client.on('messageCreate', message => {
        if (message.author.id === client.user?.id) {
            handleControlMessage(message).catch(() => {});
        }
    });
    client.once('ready', () => publishState());
}

module.exports = {
    registerMusic,
    enqueue,
    skip,
    pause,
    resume,
    stop,
    setVolume,
    removeTrack,
    toggleLoop,
    getQueue,
    nowPlayingEmbed,
    dashboardPayload,
    openDashboard,
    handleButton,
    handleModal,
    handleSelect,
    searchTracks,
    formatDuration,
    resolveTrack
};
