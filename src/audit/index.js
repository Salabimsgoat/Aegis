// Registro dos módulos independentes de auditoria. O módulo de voz é
// acionado por src/voice.js (mesma contabilidade do ranking), para não
// duplicar o listener de voiceStateUpdate.
const { registerMembersAudit } = require('./members');
const { registerMessagesAudit } = require('./messages');
const { registerChannelsAudit } = require('./channels');
const { registerRolesAudit } = require('./roles');
const { startRetentionJob, stopRetentionJob } = require('./core');

function registerAudit(client) {
    registerMembersAudit(client);
    registerMessagesAudit(client);
    registerChannelsAudit(client);
    registerRolesAudit(client);
}

module.exports = {
    registerAudit,
    startRetentionJob,
    stopRetentionJob
};
