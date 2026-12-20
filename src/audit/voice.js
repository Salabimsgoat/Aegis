// Auditoria de voz: entrada, saída e troca de canal apenas de
// participantes voluntários (voice_optin) em canais autorizados do
// ranking. Quem chama é src/voice.js, que já controla elegibilidade e
// a contabilidade de voice_stats — aqui só o registro do evento.
const { recordEvent } = require('./core');
const { formatDuration } = require('./diff');

async function logVoiceTransition(client, {
    guild,
    userId,
    userTag,
    fromChannel,
    toChannel,
    durationSeconds = null
}) {
    const member = `<@${userId}>${userTag ? ` (${userTag})` : ''}`;
    let event;
    let title;
    let summary;
    const fields = [{ name: 'Participante', value: member, inline: true }];

    if (fromChannel && toChannel) {
        event = 'voice_move';
        title = '🔀 Troca de canal de voz';
        summary = `${member} trocou de <#${fromChannel.id}> para <#${toChannel.id}>.`;
        fields.push(
            { name: 'De', value: `<#${fromChannel.id}>`, inline: true },
            { name: 'Para', value: `<#${toChannel.id}>`, inline: true }
        );
    } else if (toChannel) {
        event = 'voice_join';
        title = '🎙️ Entrada em canal de voz';
        summary = `${member} entrou em <#${toChannel.id}>.`;
        fields.push({ name: 'Canal', value: `<#${toChannel.id}>`, inline: true });
    } else {
        event = 'voice_leave';
        title = '👋 Saída de canal de voz';
        summary = `${member} saiu de <#${fromChannel.id}>.`;
        fields.push({ name: 'Canal', value: `<#${fromChannel.id}>`, inline: true });
    }

    if (durationSeconds !== null && fromChannel) {
        fields.push({
            name: 'Duração da sessão',
            value: formatDuration(durationSeconds),
            inline: true
        });
    }

    await recordEvent(client, {
        guild,
        category: 'voice',
        event,
        title,
        summary,
        fields,
        actorId: userId,
        targetId: userId,
        channelId: (toChannel ?? fromChannel).id,
        metadata: durationSeconds !== null
            ? { durationSeconds: Math.floor(durationSeconds) }
            : null
    });
}

module.exports = { logVoiceTransition };
