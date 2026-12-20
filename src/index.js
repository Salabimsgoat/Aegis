require('dotenv').config();

const {
    Client,
    GatewayIntentBits,
    ActivityType,
    OAuth2Scopes,
    PermissionFlagsBits
} = require('discord.js');

const {
    registerVoice,
    stopVoice
} = require('./voice');

const {
    commands,
    registerCommands
} = require('./commands');

const {
    testReports,
    testLogChannel
} = require('./reports');

const {
    linkCommands,
    registerLink
} = require('./link');

const {
    startAutomatic,
    stopAutomatic
} = require('./automatic');

const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildVoiceStates
    ]
});

let shuttingDown = false;

registerVoice(client);
registerCommands(client);
registerLink(client);

async function setupGuild(guild) {
    try {
        const availableCommands = [...commands];

        if (guild.id === process.env.SOURCE_GUILD_ID) {
            availableCommands.push(...linkCommands);
        }

        await guild.commands.set(
            availableCommands.map(c => c.toJSON())
        );

        console.log(`[OK] Comandos: ${guild.name}`);

    } catch (error) {
        console.error('[COMMANDS]', error.message);
    }
}

client.once('clientReady', async () => {
    console.log('\n==========================');
    console.log('      GAEL ONLINE');
    console.log('==========================');
    console.log(`Conectado: ${client.user.tag}`);
    console.log(`Servidores: ${client.guilds.cache.size}`);

    client.user.setPresence({
        activities: [{
            name: 'Rankings de voz',
            type: ActivityType.Watching
        }],
        status: 'online'
    });

    for (const guild of client.guilds.cache.values()) {
        await setupGuild(guild);
    }

    const invite = client.generateInvite({
        scopes: [
            OAuth2Scopes.Bot,
            OAuth2Scopes.ApplicationsCommands
        ],
        permissions: [
            PermissionFlagsBits.ViewChannel,
            PermissionFlagsBits.SendMessages,
            PermissionFlagsBits.EmbedLinks
        ]
    });

    console.log(`Convite: ${invite}`);

    try {
        await testReports(client);
        await testLogChannel(client);
    } catch (error) {
        console.error('[STARTUP]', error.message);
    }

    if (!shuttingDown) {
        startAutomatic(client);
    }

    console.log('[OK] Gael operacional.');
});

client.on('guildCreate', async guild => {
    await setupGuild(guild);
});

client.on('error', error => {
    console.error('[DISCORD]', error.message);
});

client.on('warn', message => {
    console.warn('[WARN]', message);
});

async function shutdown() {
    if (shuttingDown) return;

    shuttingDown = true;

    console.log('\n[GAEL] Encerrando sistema...');

    try {
        stopAutomatic();

        if (client.isReady()) {
            stopVoice(client);
        }

        console.log('[OK] Estatísticas salvas.');

    } catch (error) {
        console.error('[SHUTDOWN]', error.message);

    } finally {
        await client.destroy();

        console.log('[OK] Gael desligado.');
        process.exit(0);
    }
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

process.on('unhandledRejection', error => {
    console.error('[PROMISE]', error);
});

if (!process.env.DISCORD_TOKEN) {
    console.error('[ERRO] Token ausente no .env');
    process.exit(1);
}

client.login(process.env.DISCORD_TOKEN).catch(error => {
    console.error('[LOGIN]', error.message);
    process.exit(1);
});