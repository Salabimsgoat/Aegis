# Gael

Bot de Discord (discord.js v14 + SQLite) com ranking de voz voluntário e
sistema avançado de logs de auditoria por categoria.

## Como funciona

- **Ranking de voz (opt-in):** `/participar` entra, `/sairranking` sai e
  apaga as estatísticas, `/rank` e `/perfil` consultam. Só conta tempo em
  canais de voz públicos autorizados com `/configvoz` (Gerenciar servidor).
- **Auditoria:** módulos independentes por categoria registram eventos num
  canal administrativo **restrito** do servidor de origem:
  - **Membros** — entrada, saída, apelido, cargos adicionados/removidos,
    expulsão, banimento/desbanimento e timeout.
  - **Mensagens** — edição, exclusão e limpeza em massa, só com canal,
    autor (quando o Discord entrega), horário e quantidade.
    **O conteúdo nunca é arquivado** e DMs nunca são registradas.
  - **Canais** — criação, exclusão, nome, categoria e permissões
    específicas (diff resumido por alvo).
  - **Cargos** — criação, exclusão, nome, cor e permissões (diff).
  - **Voz** — entrada, saída e troca de canal apenas de participantes
    voluntários do ranking, com duração da sessão.
- **Relatórios externos:** estatísticas agregadas (sem registros
  individuais) a cada 15 minutos para um canal de um servidor privado,
  somente com pelo menos 5 participantes voluntários.

Responsáveis por ações administrativas só são nomeados quando confirmados
pelos **Audit Logs do Discord**; sem confirmação, o log diz
"não confirmado". O bot nunca infere executor.

## Configuração

Basta o proprietário do servidor de origem rodar **`/config`** sem nenhuma opção: o bot procura um canal administrativo restrito chamado `#log`, liga todas as categorias, ativa os relatórios agregados e usa retenção de 30 dias. As opções do comando existem só para quem quiser personalizar (outro canal, desligar uma categoria, outra retenção).

A autorização é exclusivamente pelo comando **`/config`**, apenas pelo
**dono** do servidor de origem (`SOURCE_GUILD_ID`), escolhendo:

- `canal` — canal administrativo restrito (quem não é da equipe não pode
  ver; o bot valida isso);
- toggles `membros`, `mensagens`, `canais`, `cargos`, `voz`;
- `relatorios` — relatórios externos agregados (exige
  `DESTINATION_CHANNEL_ID` configurado na hospedagem; sem ele, o `/config`
  avisa e não ativa);
- `retencao` — 7, 30 ou 90 dias. Os registros (metadados, sem conteúdo
  de mensagem) expiram e são apagados automaticamente;
- `confirmar` — confirmação explícita da autorização.

Outros comandos: `/status` e `/teste` (administradores), `/desativar`
(dono/administradores) e `/auditinfo`, que qualquer membro pode usar para
ver quais categorias estão ativas e por quanto tempo os registros ficam.

Logs individuais só são gerados no servidor de origem autorizado; outros
servidores onde o bot estiver não geram logs.

## Instalação

Requer Node.js 20 ou superior.

```bash
npm install
cp .env.example .env   # preencha os valores
npm start
```

### Variáveis de ambiente

| Variável | Descrição |
| --- | --- |
| `DISCORD_TOKEN` | Token do bot. Nunca commite nem compartilhe. |
| `SOURCE_GUILD_ID` | ID do servidor de origem (o que gera os logs). Configuração atual: Ꝭĝatum, `1583160981956202627`. |
| `OWNER_IDS` | IDs, separados por vírgula, que recebem DM de inicialização. |
| `DESTINATION_CHANNEL_ID` | Canal no servidor privado para os relatórios agregados. Configuração atual: canal `1583959463994335446` no servidor Aegis (`1581206904603156542`). |
| `DATABASE_PATH` | Caminho do SQLite (padrão `data/gael.db`). Em hospedagem, use uma pasta/volume persistente. |

Os IDs acima são o exemplo real já preenchido no `.env.example` (IDs não
são segredos); o código lê tudo das variáveis, então dá para trocar sem
mexer no código. Só o `DISCORD_TOKEN` é segredo.

### Hospedagem (Bot-Hosting.net)

Importe o repositório do GitHub, use Node 24, arquivo de entrada
`src/index.js` (o `npm start` roda o mesmo arquivo) e cadastre as
variáveis acima no painel do serviço. Aponte `DATABASE_PATH` para uma
pasta que persista entre reinícios/redeploys; sem isso, ranking,
configuração do `/config` e registros de auditoria se perdem quando o
container recria.

### Intents e permissões

No Discord Developer Portal, ative o intent privilegiado
**Server Members Intent**. O bot usa os intents `Guilds`, `GuildMembers`,
`GuildMessages`, `GuildVoiceStates` e `GuildModeration` — **sem**
`MessageContent`, de propósito: ele não lê o conteúdo das mensagens.

Permissões do bot nos servidores: **Ver canal**, **Enviar mensagens**,
**Inserir links** (embeds) e **Ver registro de auditoria** (para confirmar
responsáveis). O link de convite impresso na inicialização já pede essas
permissões e os escopos `bot` + `applications.commands`.

## Privacidade e retenção

- Sem conteúdo de mensagens, sem DMs, sem gravação de áudio.
- Voz só de participantes voluntários em canais autorizados do ranking.
- Registros de auditoria são metadados com prazo de retenção configurável
  (7/30/90 dias) e expurgo automático. As mensagens de log no canal
  administrativo seguem a retenção do próprio Discord — apague-as
  manualmente se quiser o mesmo prazo lá.
- Para o servidor privado vão somente relatórios agregados, nunca
  registros individuais.

## Testes

```bash
npm test
```

Cobrem diffs de permissões/cargos/canais, formatação de duração, retenção
e expurgo com banco temporário, identificação de executor só com
confirmação dos Audit Logs e a garantia de que conteúdo de mensagem não é
persistido.


## Repasse do canal de logs

Depois do `/config`, tudo que o bot de logs existente publica no canal de log restrito do servidor de origem (`LOG_CHANNEL_ID`) é repassado como está — texto, embeds e anexos (`.log`/`.json` incluídos) — para o canal do servidor privado (`DESTINATION_CHANNEL_ID`). O Gael não repassa as próprias mensagens, não pinga ninguém no destino e não grava esse conteúdo no banco. Requer a **Message Content Intent** ativada no Developer Portal.
