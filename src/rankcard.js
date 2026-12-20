// Card de perfil do ranking: mistura do card pastel (level/rank/
// streak/top/barra) com o card anime (avatar grande à esquerda,
// fundo escuro). XP vem do tempo em call: 1 minuto = 10 XP.
const { createCanvas, loadImage } = require('@napi-rs/canvas');
const { GIFEncoder, quantize, applyPalette } = require('gifenc');

const XP_PER_MINUTE = 10;

function xpForLevel(level) {
    if (level <= 1) return 0;
    return Math.round(60 * Math.pow(level - 1, 1.8));
}

function levelFromXp(xp) {
    let level = 1;
    while (xpForLevel(level + 1) <= xp) level++;
    const current = xpForLevel(level);
    const next = xpForLevel(level + 1);
    return {
        level,
        xp,
        levelXp: xp - current,
        levelSpan: next - current,
        nextLevelXp: next,
        progress: next > current ? (xp - current) / (next - current) : 0
    };
}

function xpFromSeconds(seconds) {
    return Math.floor(seconds / 60) * XP_PER_MINUTE;
}

// Dias seguidos com call, contando hoje ou ontem como último dia.
function streakFromDays(days, today) {
    const set = new Set(days);
    const cursor = new Date(`${today}T12:00:00Z`);
    if (!set.has(today)) cursor.setUTCDate(cursor.getUTCDate() - 1);
    let streak = 0;
    while (set.has(cursor.toISOString().slice(0, 10))) {
        streak++;
        cursor.setUTCDate(cursor.getUTCDate() - 1);
    }
    return streak;
}

function todaySaoPaulo(now = new Date()) {
    return new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/Sao_Paulo',
        year: 'numeric', month: '2-digit', day: '2-digit'
    }).format(now);
}

function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
}

async function renderRankCard({
    displayName, avatarUrl, avatarImage, backgroundImage,
    seconds, rank, totalRanked, streak,
    animation = 1, shine = -1, pulse = 1, colors = DEFAULT_COLORS
}) {
    const W = 1000;
    const H = 320;
    const canvas = createCanvas(W, H);
    const ctx = canvas.getContext('2d');

    // Sem fundo atrás: fora do card é transparente; o gradiente
    // escuro roxo/rosa/azul fica só dentro do painel arredondado.
    ctx.clearRect(0, 0, W, H);
    ctx.save();
    roundRect(ctx, 8, 8, W - 16, H - 16, 40);
    ctx.clip();
    const bg = ctx.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, '#2a1638');
    bg.addColorStop(0.45, '#4a1e4d');
    bg.addColorStop(1, '#1d2a52');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);
    if (backgroundImage) {
        // Fundo animado personalizado (frames do vídeo) com véu
        // escuro para o texto continuar legível.
        ctx.drawImage(backgroundImage, 0, 0, W, H);
        const veil = ctx.createLinearGradient(0, 0, W, 0);
        veil.addColorStop(0, 'rgba(10,6,24,0.55)');
        veil.addColorStop(0.55, 'rgba(10,6,24,0.45)');
        veil.addColorStop(1, 'rgba(10,6,24,0.25)');
        ctx.fillStyle = veil;
        ctx.fillRect(0, 0, W, H);
    }
    for (const [x, y, r, color] of [
        [120, 40, 220, `rgba(232,67,147,${0.35 * pulse})`],
        [880, 300, 260, `rgba(84,140,255,${0.30 * pulse})`],
        [620, 0, 180, `rgba(121,84,196,${0.35 * pulse})`]
    ]) {
        const glow = ctx.createRadialGradient(x, y, 0, x, y, r);
        glow.addColorStop(0, color);
        glow.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = glow;
        ctx.fillRect(0, 0, W, H);
    }

    // Painel de vidro.
    roundRect(ctx, 24, 24, W - 48, H - 48, 36);
    ctx.fillStyle = 'rgba(255,255,255,0.10)';
    ctx.fill();
    ctx.restore();
    roundRect(ctx, 8, 8, W - 16, H - 16, 40);
    ctx.strokeStyle = colors.border;
    ctx.lineWidth = 2;
    ctx.stroke();

    // Avatar grande arredondado à esquerda.
    const ax = 56;
    const ay = 56;
    const as = 208;
    ctx.save();
    roundRect(ctx, ax, ay, as, as, 42);
    ctx.clip();
    ctx.fillStyle = '#7954c4';
    ctx.fillRect(ax, ay, as, as);
    if (avatarImage) {
        ctx.drawImage(avatarImage, ax, ay, as, as);
    } else if (avatarUrl) {
        try {
            const response = await fetch(avatarUrl);
            if (response.ok) {
                const image = await loadImage(
                    Buffer.from(await response.arrayBuffer()));
                ctx.drawImage(image, ax, ay, as, as);
            }
        } catch { /* mantém o fundo roxo */ }
    }
    ctx.restore();
    roundRect(ctx, ax, ay, as, as, 42);
    ctx.strokeStyle = 'rgba(255,255,255,0.5)';
    ctx.lineWidth = 3;
    ctx.stroke();

    const xp = xpFromSeconds(seconds);
    const info = levelFromXp(xp);
    const topPercent = totalRanked > 0
        ? Math.max(1, Math.ceil((rank / totalRanked) * 100))
        : 100;

    const tx = 300;
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 54px sans-serif';
    const name = displayName.length > 18
        ? `${displayName.slice(0, 17)}…` : displayName;
    ctx.fillText(name, tx, 104);

    // Selo Gael.
    ctx.font = 'bold 24px sans-serif';
    const badge = 'GAEL RANKED';
    const bw = ctx.measureText(badge).width + 36;
    roundRect(ctx, W - 56 - bw, 56, bw, 42, 21);
    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    ctx.fill();
    ctx.fillStyle = colors.badge;
    ctx.fillText(badge, W - 56 - bw + 18, 86);

    const stats = [
        ['LEVEL', String(info.level)],
        ['RANK', `#${rank}`],
        ['STREAK', `${streak}d`],
        ['TOP', `${topPercent}%`]
    ];
    stats.forEach(([label, value], index) => {
        const x = tx + index * 168;
        ctx.fillStyle = 'rgba(255,255,255,0.65)';
        ctx.font = 'bold 21px sans-serif';
        ctx.fillText(label, x, 152);
        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 44px sans-serif';
        ctx.fillText(value, x, 198);
    });

    // Barra de XP.
    const bx = tx;
    const by = 232;
    const bwBar = W - tx - 56;
    roundRect(ctx, bx, by, bwBar, 20, 10);
    ctx.fillStyle = 'rgba(255,255,255,0.22)';
    ctx.fill();
    const filled = Math.max(20, bwBar * Math.min(1, info.progress) * animation);
    const barGradient = ctx.createLinearGradient(bx, 0, bx + bwBar, 0);
    barGradient.addColorStop(0, colors.accent);
    barGradient.addColorStop(1, colors.accent2);
    roundRect(ctx, bx, by, filled, 20, 10);
    ctx.fillStyle = barGradient;
    ctx.fill();

    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.font = '26px sans-serif';
    const xpText = `${info.levelXp.toLocaleString('pt-BR')} / `
        + `${info.levelSpan.toLocaleString('pt-BR')} XP`;
    ctx.fillText(xpText, bx, by + 52);
    const pct = `${Math.floor(info.progress * 100)}%`;
    ctx.fillText(pct, bx + bwBar - ctx.measureText(pct).width, by + 52);

    if (shine >= 0) {
        ctx.save();
        roundRect(ctx, 8, 8, W - 16, H - 16, 40);
        ctx.clip();
        const sx = -220 + shine * (W + 440);
        const band = ctx.createLinearGradient(sx, 0, sx + 220, 0);
        band.addColorStop(0, 'rgba(255,255,255,0)');
        band.addColorStop(0.5, 'rgba(255,255,255,0.16)');
        band.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = band;
        ctx.transform(1, 0, -0.35, 1, 0, 0);
        ctx.fillRect(sx, 0, 220, H);
        ctx.restore();
    }

    return canvas;
}

async function renderRankCardPng(data) {
    const canvas = await renderRankCard(data);
    return canvas.toBuffer('image/png');
}

// GIF animado: barra de XP enchendo, brilho varrendo o card e os
// glows pulsando, em loop. Fundo transparente fora do card.
// Cores temáticas combinando com o fundo animado de cada um.
const THEME_COLORS = {
    goku: { accent: '#38bdf8', accent2: '#818cf8', badge: '#bae6fd', border: 'rgba(56,189,248,0.65)' },
    sung: { accent: '#a855f7', accent2: '#38bdf8', badge: '#e9d5ff', border: 'rgba(168,85,247,0.65)' }
};
const DEFAULT_COLORS = {
    accent: '#e84393', accent2: '#7b61ff',
    badge: '#ffb3d9', border: 'rgba(255,255,255,0.35)'
};

const THEMES = {
    '1524775374809202819': 'goku', // salabim
    '1509917907822317702': 'sung' // mimas
};

async function loadBackgroundFrames(theme) {
    if (!theme) return [];
    const fs = require('fs');
    const path = require('path');
    // Frames guardados em base64 (um por linha) para caberem no repo.
    const file = path.join(__dirname, '..', 'assets', 'cards', `${theme}.b64`);
    try {
        const lines = fs.readFileSync(file, 'utf8').trim().split('\n');
        return await Promise.all(lines.map(line =>
            loadImage(Buffer.from(line, 'base64'))));
    } catch {
        return [];
    }
}

async function renderRankCardGif(data) {
    const theme = data.theme ?? THEMES[data.userId];
    const backgroundFrames = await loadBackgroundFrames(theme);
    const colors = THEME_COLORS[theme] ?? DEFAULT_COLORS;
    let avatarImage = null;
    if (data.avatarUrl) {
        try {
            const response = await fetch(data.avatarUrl);
            if (response.ok) {
                avatarImage = await loadImage(
                    Buffer.from(await response.arrayBuffer()));
            }
        } catch { /* sem avatar */ }
    }
    const frames = 24;
    const gif = GIFEncoder();
    // Paleta tirada de um frame com a barra de XP cheia: se fosse do
    // primeiro frame (barra vazia), a cor temática da barra nem
    // entrava na paleta e ela saía com a cor errada.
    const paletteCanvas = await renderRankCard({
        ...data,
        avatarImage,
        backgroundImage: backgroundFrames[0] ?? null,
        colors,
        animation: 1,
        shine: 0.5,
        pulse: 1
    });
    const paletteCtx = paletteCanvas.getContext('2d');
    const { data: palettePixels } = paletteCtx.getImageData(
        0, 0, paletteCanvas.width, paletteCanvas.height);
    const palette = quantize(palettePixels, 256, { format: 'rgba4444' });
    for (let frame = 0; frame < frames; frame++) {
        const t = frame / (frames - 1);
        const ease = 1 - Math.pow(1 - Math.min(1, t * 1.6), 3);
        const canvas = await renderRankCard({
            ...data,
            avatarImage,
            backgroundImage: backgroundFrames.length
                ? backgroundFrames[frame % backgroundFrames.length]
                : null,
            colors,
            animation: ease,
            shine: t,
            pulse: 0.8 + 0.35 * Math.sin(t * Math.PI * 2)
        });
        const ctx = canvas.getContext('2d');
        const { data: pixels, width, height } =
            ctx.getImageData(0, 0, canvas.width, canvas.height);
        const index = applyPalette(pixels, palette, 'rgba4444');
        gif.writeFrame(index, width, height, {
            palette: frame === 0 ? palette : undefined,
            delay: 80, transparent: true, repeat: 0
        });
    }
    gif.finish();
    return Buffer.from(gif.bytes());
}

module.exports = {
    XP_PER_MINUTE,
    xpForLevel,
    levelFromXp,
    xpFromSeconds,
    streakFromDays,
    todaySaoPaulo,
    renderRankCard: renderRankCardPng,
    renderRankCardGif,
    THEMES
};
