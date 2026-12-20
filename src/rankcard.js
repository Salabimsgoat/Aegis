// Card de perfil do ranking: mistura do card pastel (level/rank/
// streak/top/barra) com o card anime (avatar grande à esquerda,
// fundo escuro). XP vem do tempo em call: 1 minuto = 10 XP.
const { createCanvas, loadImage } = require('@napi-rs/canvas');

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
    displayName, avatarUrl, seconds, rank, totalRanked, streak
}) {
    const W = 1000;
    const H = 320;
    const canvas = createCanvas(W, H);
    const ctx = canvas.getContext('2d');

    // Fundo: gradiente escuro roxo/rosa/azul com brilhos (mix dos dois).
    const bg = ctx.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, '#2a1638');
    bg.addColorStop(0.45, '#4a1e4d');
    bg.addColorStop(1, '#1d2a52');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);
    for (const [x, y, r, color] of [
        [120, 40, 220, 'rgba(232,67,147,0.35)'],
        [880, 300, 260, 'rgba(84,140,255,0.30)'],
        [620, 0, 180, 'rgba(121,84,196,0.35)']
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
    ctx.strokeStyle = 'rgba(255,255,255,0.25)';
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
    if (avatarUrl) {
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
    ctx.fillStyle = '#ffb3d9';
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
    const filled = Math.max(20, bwBar * Math.min(1, info.progress));
    const barGradient = ctx.createLinearGradient(bx, 0, bx + bwBar, 0);
    barGradient.addColorStop(0, '#e84393');
    barGradient.addColorStop(1, '#7b61ff');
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

    return canvas.toBuffer('image/png');
}

module.exports = {
    XP_PER_MINUTE,
    xpForLevel,
    levelFromXp,
    xpFromSeconds,
    streakFromDays,
    todaySaoPaulo,
    renderRankCard
};
