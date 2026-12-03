# Canal do WhatsApp

Tudo o que é específico do WhatsApp (Cloud API oficial da Meta) fica em [`convex/canal.ts`](../../convex/canal.ts). O resto do backend só conhece:

- **Mensagem recebida:** `{ telefone, texto, opcaoEscolhida }`. Ela chega em `entregarParaTriagem`, dentro de `canal.ts`, e segue para [`convex/pacientes.ts`](../../convex/pacientes.ts) (aceite do termo e histórico). É ali que a triagem vai se conectar.
- **Envio:** as funções internas `canal.enviarTexto`, `canal.enviarBotoes` (até 3), `canal.enviarLista` (até 10), `canal.enviarMidia` (documento ou vídeo por link) e `canal.enviarEmSequencia` (várias mensagens que precisam chegar nesta ordem, como boas-vindas → cartilha → termo).

## Como o canal se comporta

| Situação                                                   | O que acontece                                                                                                                                                                                                       |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A Meta entrega a mesma mensagem duas vezes                 | A segunda é ignorada (pelo ID da mensagem).                                                                                                                                                                          |
| A paciente toca num botão ou numa opção da lista           | `opcaoEscolhida` é o `id` da opção. Um toque num botão de uma pergunta antiga conta como resposta errada.                                                                                                            |
| A paciente digita o número ("2", "2.", "opção 2")          | Vale como a opção 2 da pergunta em aberto.                                                                                                                                                                           |
| A paciente digita o nome ("insonia", "Insônia")            | Vale só se for o nome exato da opção, sem ligar para acento, maiúscula ou pontuação. Erro de digitação ("ansieade") não vale, a menos que `CANAL_TOLERAR_ERRO_DIGITACAO=true`.                                       |
| A resposta não é nenhuma opção                             | O robô diz "Não entendi sua resposta…" e repete a pergunta. A mensagem também segue para a triagem, para um pedido de ajuda escrito não se perder.                                                                   |
| 3ª resposta errada seguida na mesma pergunta               | O robô para de repetir e manda a mensagem que encaminha para o canal de atendimento do hospital (editável em Configurações), com o lembrete de que ela pode escrever CARTILHA. Ele **não** manda a cartilha sozinho. |
| Áudio, foto, figurinha etc.                                | Chega com `texto: ""` e `opcaoEscolhida: null`.                                                                                                                                                                      |
| A psicóloga ou o enfermeiro responde pelo site             | `enviarTexto` com `remetente: { tipo: 'profissional', nome, funcao }`. A mensagem começa com `*Ana (psicóloga):*`.                                                                                                   |
| A resposta sai mais de 24 h depois da última mensagem dela | A mensagem fica guardada e a paciente recebe o aviso aprovado (`nova_mensagem_equipe`). Quando ela responder, tudo o que estava guardado é enviado. A função devolve `aguardando_paciente`.                          |

## Pacientes, hospital, crise, aceite e histórico

Regras em [`convex/pacientes.ts`](../../convex/pacientes.ts), nesta ordem para cada mensagem:

1. **Palavras de risco** (lista editável, tabela `palavrasDeRisco`): se a mensagem tiver uma delas, o robô manda a mensagem fixa com o CVV (188) e o SAMU (192), e o hospital recebe um alerta só com telefone e horário. O texto não é guardado antes do aceite. Se ela ainda não escolheu o hospital, o alerta aparece para o hospital que ela escolher. A crise vem sempre antes de tudo.
2. **"apagar meus dados"**: o robô confirma o recebimento e o pedido aparece para a equipe do hospital dela (`listarPedidosDeExclusao`), que confirma no site (`apagarDadosDaPaciente`). Isso apaga o cadastro, as mensagens, os alertas e os registros do canal; fica só um registro mínimo (`exclusoesRealizadas`: hospital, quem apagou e quando).
3. **CARTILHA**: se ela escrever "cartilha" (sem ligar para maiúscula, acento ou pontuação), "quero a cartilha" ou "manda a cartilha", o robô manda o PDF de novo. Vale a qualquer momento: antes ou depois do aceite e no meio da triagem. Não conta como resposta errada: depois do PDF, o robô repete a pergunta que estava em aberto. Se o hospital não tiver cartilha nem reserva, ela recebe "A cartilha ainda não está disponível" e a equipe recebe um aviso na página Avisos.
4. **Hospital**: se a mensagem tiver o código de um hospital como palavra separada ("Oi, sou uma paciente do ACC"), ela fica ligada a ele. Sem código: com um hospital só cadastrado, ela é ligada a ele; com mais de um, o robô pergunta "Em qual hospital você faz tratamento?".
5. **Primeira conversa e termo**: o robô manda, nesta ordem, (1) a boas-vindas, (2) a cartilha em PDF e (3) o termo do hospital com "Aceito" e "Não aceito". Antes do aceite, nenhum texto é guardado; só a data em que a boas-vindas e a cartilha foram enviadas, para não repetir. Sem termo publicado, nada é guardado. Se o hospital publicar uma versão nova do termo, o robô pede o aceite de novo.
6. **Histórico**: depois do aceite, toda mensagem que entra e sai vai para `mensagensConversa` (paciente, robô ou profissional).

### Cartilha da paciente (PDF)

- A equipe do hospital sobe o PDF em **Configurações → Cartilha da paciente** (só PDF, até 10 MB) e vê qual está valendo (nome e data). Só a pessoa responsável pela equipe pode trocar.
- O arquivo fica no armazenamento de arquivos do Convex, ligado ao hospital ([`convex/cartilha.ts`](../../convex/cartilha.ts)). **Não tem endereço público.**
- Para enviar, o robô sobe o arquivo para a Meta (`POST /<PHONE_NUMBER_ID>/media`) e manda como documento pelo **media ID**. O ID e a data ficam guardados. Os IDs da Meta vencem em 30 dias: o robô sobe de novo depois de 25 dias, quando o PDF é trocado ou se a Meta recusar o ID.
- A cartilha vai **uma vez só**, com o termo, na primeira conversa. Depois, só quando ela escreve CARTILHA. Trocar o PDF não manda de novo para quem já recebeu.
- No modo simulado, a Meta não é chamada: o log mostra `[canal:simulado] enviaria a cartilha do hospital`.
- `CANAL_CARTILHA_URL` é só **reserva**, para quando o hospital ainda não subiu o PDF. Sem PDF e sem reserva, o termo vai sem a cartilha e Configurações mostra "Falta a cartilha da paciente".

### Termo de consentimento (por hospital)

O hospital é o controlador dos dados (nós somos operadores), então cada hospital tem o próprio termo. Em **Configurações → Termo de consentimento**, a pessoa responsável pela equipe escreve o texto curto (vai no WhatsApp, até 1024 letras com a referência), o link ou a referência ao termo completo e o nome da versão, e publica. A tela lembra o que o termo precisa dizer:

- que as mensagens passam pelo WhatsApp (Meta);
- que é um primeiro contato que não substitui a avaliação psicológica;
- que ela pode pedir "apagar meus dados" e a cartilha (escrevendo CARTILHA);
- para que os dados são usados.

O termo antigo, igual para todos os hospitais (sem `organizationId`), continua valendo para o hospital que ainda não publicou o seu. Para copiá-lo para cada hospital com a **mesma versão** (os aceites já dados continuam valendo), rode uma vez:

```bash
npx convex run pacientes:migrarTermoGlobalParaHospitais
```

### Textos editáveis em Configurações

Boas-vindas da primeira conversa, mensagem final da triagem, explicação da lista de problemas e mensagem para quem escreve algo que não é resposta. A boas-vindas e a mensagem final deixam claro que a conversa é um **primeiro contato** com a equipe de psicologia e **não substitui** a avaliação de um psicólogo, sem prometer prazo de retorno. O CVV (188) e o SAMU (192) continuam como antes: na mensagem de crise, na mensagem final depois de uma resposta de risco e na mensagem livre.

## Triagem de entrada

Regras em [`convex/triagem.ts`](../../convex/triagem.ts), [`convex/lib/protocolo.ts`](../../convex/lib/protocolo.ts) e [`convex/lib/configuracaoTriagem.ts`](../../convex/lib/configuracaoTriagem.ts):

1. **Cadastro** (logo depois do aceite), numa pergunta só: "Para começar, escreva seu nome completo e, se souber, o número do seu prontuário." O robô separa o nome do número (o apelido passa a ser o primeiro nome; sem número, o prontuário fica vazio). Resposta sem letras: ele pede de novo. A equipe pode corrigir no site.
2. **Termômetro de Distress (DT) por formulário** (WhatsApp Flow), em duas partes. Primeiro, uma mensagem com o botão _Responder_ abre a tela da nota de 0 a 10 (textos oficiais do formulário "DT - Termômetro de Distress e Lista de Problemas" do A.C.Camargo). Só com nota **7 ou mais** (o corte), vem a segunda parte: a Lista de Problemas, com uma tela por grupo (Práticos, Familiares, Emocionais, Envolvimento espiritual/ religioso, Físicos), caixas para marcar SIM (sem marca = NÃO) e a tela final "Outros problemas:" (opcional). Veja [Formulário do Termômetro](#formulário-do-termômetro-whatsapp-flow).
3. **Reserva por mensagens** (como antes): se o formulário estiver desligado em Configurações, se ainda não existir na conta da Meta, ou se ela escrever TEXTO (ou digitar a nota) em vez de abrir o formulário, o termômetro vai por mensagens: ela escreve o número de 0 a 10; em cada grupo, escreve os números dos itens ("1, 3") ou "nenhum", e o robô confirma com "Certo" / "Corrigir"; depois vem "Outros problemas".
4. **PHQ-9 e depois GAD-7** (textos oficiais das versões brasileiras): só quando o termômetro fica no corte ou acima (configurável). Cada pergunta tem 4 opções (Nenhuma vez = 0, Vários dias = 1, Mais da metade dos dias = 2, Quase todos os dias = 3; os pontos não aparecem para a paciente); ela toca ou digita.
5. **Pergunta 9 do PHQ-9** acima de "Nenhuma vez": o caso fica urgente e a equipe é avisada assim que o PHQ-9 termina; ela recebe o CVV (188) e o SAMU (192) na mensagem seguinte, antes do GAD-7.
6. **Palavra de risco escrita**: o robô manda o CVV e o SAMU na hora, a triagem em andamento para e o caso fica urgente.
7. **Robô não entendeu** (3 respostas que não dá para ler, seguidas): a triagem para e o caso vai para a fila com o alerta cinza "Robô não entendeu". Ela recebe a mensagem automática que encaminha para o canal de atendimento do hospital (editável em Configurações, com "[canal de atendimento do hospital]" até o canal ser definido), com o CVV, o SAMU e o lembrete de que pode escrever CARTILHA.
8. **Notas de corte e prioridade** ficam em Configurações (DT 7; GAD-7 e PHQ-9 10, a confirmar com as psicólogas; regra provisória). Nenhuma IA decide nada.
9. **Reavaliação semanal**: o código existe ([`convex/crons.ts`](../../convex/crons.ts)), mas está **desligada** por configuração (`checkinSemanalAtivo`). O MVP é só a triagem de entrada.

Triagem com prioridade urgente, alta ou moderada abre um caso na fila (ou atualiza o caso aberto). Prioridade **baixa** não abre caso: a equipe recebe um aviso e as respostas ficam na ficha. Num caso aberto, a prioridade só sobe: quem fecha o caso é a equipe.

Os textos oficiais das escalas ainda estão pendentes: o protocolo usa textos provisórios ("[TEXTO OFICIAL PENDENTE: …]") até as psicólogas mandarem o texto oficial ([`docs/pedido-textos-oficiais.md`](../pedido-textos-oficiais.md)). Para publicar o protocolo com os textos oficiais: `npx convex run triagem:publicarProtocolo '{"protocolo": {...}}'` (veja o formato em `convex/lib/protocolo.ts`).

**Quem vê o quê:** cada hospital (organização) vê só as próprias pacientes, conversas, alertas e pedidos (`listarPacientes`, `listarMensagens`, `listarAlertasDeCrise`, `listarPedidosDeExclusao`). Uma paciente ainda sem hospital não aparece para ninguém.

### Configurar pelo terminal

```bash
# Cadastrar um hospital no robô (o ID é o da organização, visto no painel do Convex ou no site)
npx convex run pacientes:definirCodigoDoHospital '{"organizationId":"<id>","codigo":"ACC"}'

# Palavras de risco (definidas pela equipe de psicologia)
npx convex run pacientes:adicionarPalavraDeRisco '{"termo":"..."}'
npx convex run pacientes:removerPalavraDeRisco '{"termo":"..."}'

# Ver os hospitais cadastrados e o texto de cada link
npx convex run pacientes:listarHospitais
```

O termo, a cartilha e os textos do robô agora são editados no site, em Configurações.

Esses comandos usam aspas simples, que funcionam no Git Bash, no macOS e no Linux. No PowerShell ou no Prompt de Comando do Windows, use o Git Bash ou o painel do Convex (aba Functions).

### Link wa.me por hospital

O link abre o WhatsApp com a mensagem já escrita. Formato:

```
https://wa.me/<número do robô só com dígitos>?text=Oi%2C%20sou%20uma%20paciente%20do%20<CÓDIGO>
```

Exemplo, se o número do robô fosse +55 11 99999-0000 e o código ACC: `https://wa.me/5511999990000?text=Oi%2C%20sou%20uma%20paciente%20do%20ACC`. O `%2C` é a vírgula e o `%20` é o espaço. A mensagem vem de `mensagemDoLink` em `convex/pacientes.ts`. Um código não pode ser uma palavra da própria mensagem (por exemplo "DO" ou "OI"). Esse link pode virar QR code em qualquer gerador de QR. O número é o que a Meta der para a conta do WhatsApp Business.

### Pacientes fictícias para ver o site

Para ver a Fila, as fichas, os alertas e os avisos com dados (por exemplo na versão de teste do Railway), com o WhatsApp **simulado**:

```bash
pnpm run demo:pacientes                       # hospital A.C. Camargo ("ac-camargo") ou o único cadastrado
pnpm run demo:pacientes -- --hospital <slug>  # outro hospital (o endereço curto dele)
```

Antes das pacientes, o comando dá ao hospital uma **cartilha de teste** (um PDF de uma página, só se o hospital ainda não tiver cartilha: um PDF de verdade nunca é trocado) e um **termo de teste** do hospital (só se ele ainda não tiver o próprio).

Cria 10 pacientes fictícias, com telefones `+55 00 90000-0001` a `-0010` (o DDD 00 não existe):

| Paciente          | O que mostra                                                           |
| ----------------- | ---------------------------------------------------------------------- |
| Joana Pereira     | Pergunta 9 do PHQ-9 acima de "Nenhuma vez" → urgente, sinal de risco   |
| Luíza Costa       | Escreveu uma palavra de risco → urgente, sinal de risco                |
| Teresa Alves      | Prioridade alta                                                        |
| Cláudia Moura     | Prioridade moderada                                                    |
| Rita Gomes        | O robô não entendeu as respostas                                       |
| Maria Silva       | Termômetro abaixo do corte: GAD-7 e PHQ-9 não aplicados, só aviso      |
| Helena Rocha      | Termômetro abaixo do corte ("tres"): só aviso                          |
| Beatriz Nunes     | Cadastro incompleto                                                    |
| +55 00 90000-0009 | Recebeu a boas-vindas, a cartilha e o termo, mas ainda não aceitou     |
| Sônia Ramos       | Terminou a triagem e depois escreveu "Cartilha": recebeu o PDF de novo |

Se faltar código do hospital, termo, palavras de risco ou protocolo, o comando cria versões de teste. Rodar de novo recria as mesmas pacientes. Para apagar tudo, use o comando abaixo.

### Apagar os dados de teste

```bash
pnpm run dados:apagar-teste          # pacientes, mensagens, alertas, exclusões e registros do canal
pnpm run dados:apagar-teste --tudo   # também códigos de hospital, palavras de risco, termos e cartilhas
```

O comando se recusa a rodar se o WhatsApp real estiver ligado (com `WHATSAPP_TOKEN`).

## Formulário do Termômetro (WhatsApp Flow)

O arquivo do formulário é [`flow-termometro.json`](./flow-termometro.json). É um Flow **sem servidor próprio** (sem `data_exchange`): os textos das telas vão junto com a mensagem, saindo do protocolo publicado (enquanto o texto oficial não chega, os textos de rascunho "[TEXTO OFICIAL PENDENTE: …]"), e as respostas chegam ao webhook quando ela termina. Os nomes das telas e dos campos estão em [`convex/lib/formularioTermometro.ts`](../../convex/lib/formularioTermometro.ts): se mudar um, mude o outro.

- Se ela não terminar o formulário em **24 horas**, ela aparece no filtro da Fila **Formulário sem resposta há mais de 24 h** (sem alerta e sem abrir caso). O formulário continua aberto: se ela terminar depois, sai do filtro e a triagem segue.
- Se ela escrever outra coisa enquanto o formulário está aberto, o robô lembra de tocar em _Responder_ ou escrever TEXTO. Se digitar a nota (de 0 a 10), a triagem segue por mensagens a partir dali.
- O que ela escreve em "Outros problemas" passa pela checagem de palavras de risco, como uma mensagem.
- Em Configurações, o bloco **Termômetro de Distress no WhatsApp** liga e desliga o formulário e mostra como o termômetro está indo agora.

### Passo a passo para criar o formulário na Meta (adulto da Blooma)

Precisa de acesso de administrador à conta do WhatsApp Business da Meta. Nada disso é feito pelo código, e nenhuma chave vai no repositório.

1. Entre no [Gerenciador do WhatsApp](https://business.facebook.com/wa/manage/flows/) com a conta da Blooma e abra **Flows** (Fluxos) → **Criar Flow**.
2. Dê o nome `termometro_distresse`, escolha a categoria **Pesquisa** (Survey) e o modelo **Nenhum** (sem endpoint, sem servidor).
3. No editor, apague o JSON de exemplo e cole todo o conteúdo de [`flow-termometro.json`](./flow-termometro.json). Confira a prévia: devem aparecer 7 telas (Nota, que termina a primeira parte; as 5 da Lista de Problemas; e Outros problemas) com os textos de exemplo. Se o editor reclamar da versão (`"version": "7.0"`), troque pela versão mais nova que ele oferecer e avise o grupo.
4. Clique em **Salvar**. Para testar antes de publicar, use a prévia do editor ou envie para o seu número com o Flow em rascunho (veja o passo 6, com `WHATSAPP_FLOW_TD_MODO=draft`).
5. Clique em **Publicar**. Depois de publicado, o Flow não pode mais ser editado (para mudar, é preciso criar outro). Copie o **ID do Flow** (um número, mostrado na lista de Flows).
6. Coloque o ID numa variável de ambiente do Convex (no terminal, na pasta do projeto, ou no painel do Convex em _Settings → Environment Variables_):

   ```bash
   npx convex env set WHATSAPP_FLOW_TD_ID 1234567890123456
   ```

   Para testar o Flow ainda em rascunho: `npx convex env set WHATSAPP_FLOW_TD_MODO draft` (apague depois de publicar: `npx convex env remove WHATSAPP_FLOW_TD_MODO`).

7. Pronto: as próximas triagens já mandam o formulário. Se algo der errado no celular, desligue o formulário em Configurações; o termômetro volta a ir por mensagens.

## Modo simulado

Enquanto `WHATSAPP_TOKEN` ou `WHATSAPP_PHONE_NUMBER_ID` não estiverem definidos, nada sai de verdade: cada envio aparece nos logs do Convex como `[canal:simulado] enviaria {...}`, com o JSON exato que seria mandado à Meta. O texto das pacientes só aparece nos logs no modo simulado; no modo real, o log guarda só o nome do evento.

### Testar sem a Meta

Com `pnpm run dev:all` rodando, envie um dos exemplos de [`exemplos/`](./exemplos):

```bash
pnpm run whatsapp:simular 01-texto-oi
```

O script troca o horário pelo atual e gera um ID novo, para o mesmo exemplo poder ser enviado várias vezes. Para testar a mensagem repetida, envie duas vezes com `--mesmo-id`:

```bash
pnpm run whatsapp:simular 01-texto-oi --mesmo-id
```

Para testar os envios, chame as funções diretamente:

```bash
npx convex run canal:enviarLista '{"telefone":"5511999998888","texto":"Sobre o que você quer conversar?","textoBotao":"Ver opções","opcoes":[{"id":"ansiedade","titulo":"Ansiedade"},{"id":"insonia","titulo":"Insônia"},{"id":"outro","titulo":"Outro assunto"}]}'
```

Sugestão de roteiro: `01-texto-oi` (a paciente escreve), depois o `enviarLista` acima e então `04-numero-digitado` ou `05-nome-digitado`. As duas devem chegar com `opcaoEscolhida: "insonia"`.

| Exemplo              | O que simula                             |
| -------------------- | ---------------------------------------- |
| `01-texto-oi`        | Mensagem de texto                        |
| `02-botao-tocado`    | Toque num botão (`ansiedade`)            |
| `03-lista-escolhida` | Escolha numa lista (`insonia`)           |
| `04-numero-digitado` | Digitou "2"                              |
| `05-nome-digitado`   | Digitou "insonia"                        |
| `06-audio`           | Mensagem de voz (tipo ainda não tratado) |
| `07-status-entregue` | Aviso de entrega da Meta (é ignorado)    |

Para simular outra paciente e outro texto ou botão, use `--telefone`, `--texto` e `--opcao` (com `--titulo`):

```bash
pnpm run whatsapp:simular 01-texto-oi --telefone 5511900000001 --texto "Oi, sou uma paciente do ACC"
pnpm run whatsapp:simular 02-botao-tocado --telefone 5511900000001 --opcao termo_aceito --titulo Aceito
pnpm run whatsapp:simular 01-texto-oi --telefone 5511900000001 --texto "Maria da Silva, prontuário 12345"
```

No modo simulado, o formulário do Termômetro aparece nos logs (`[canal:simulado] enviaria {..."type":"flow"...}`). Para simular a paciente terminando o formulário:

```bash
pnpm run whatsapp:formulario -- --telefone 5511900000001 --nota 8
pnpm run whatsapp:formulario -- --telefone 5511900000001 --grupo1 1 --grupo3 1 --outros "dor nas costas"
```

O primeiro comando responde a primeira parte (`--nota`, de 0 a 10); o segundo, a Lista de Problemas, que só chega com nota 7 ou mais: `--grupo1` a `--grupo5` são os números dos itens marcados em cada grupo; `--outros` é opcional. O script manda ao webhook a mesma mensagem (`nfm_reply`) que a Meta manda.

## Quando a conta da Meta existir

Defina no Convex (`npx convex env set NOME valor`):

| Variável                       | Para quê                                                                                |
| ------------------------------ | --------------------------------------------------------------------------------------- |
| `WHATSAPP_TOKEN`               | Token de acesso da Cloud API. Liga o envio real.                                        |
| `WHATSAPP_PHONE_NUMBER_ID`     | ID do número que envia as mensagens.                                                    |
| `WHATSAPP_APP_SECRET`          | Segredo do app. Obrigatório no modo real: confere a assinatura de cada webhook.         |
| `WHATSAPP_VERIFY_TOKEN`        | Texto combinado com a Meta para ela validar a URL do webhook.                           |
| `WHATSAPP_API_VERSION`         | Opcional. Versão da Graph API (padrão `v23.0`).                                         |
| `WHATSAPP_TEMPLATE_AVISO`      | Opcional. Nome do modelo de aviso (padrão `nova_mensagem_equipe`).                      |
| `WHATSAPP_TEMPLATE_IDIOMA`     | Opcional. Idioma do modelo (padrão `pt_BR`).                                            |
| `CANAL_CARTILHA_URL`           | Opcional. **Só reserva**: link público da cartilha enquanto o hospital não subiu o PDF. |
| `CANAL_CARTILHA_NOME`          | Opcional. Nome do arquivo da cartilha de reserva (padrão `cartilha.pdf`).               |
| `CANAL_TOLERAR_ERRO_DIGITACAO` | Opcional. `true` aceita um erro pequeno de digitação no nome da opção.                  |
| `WHATSAPP_FLOW_TD_ID`          | ID do formulário do Termômetro criado na Meta. Sem ele, o termômetro vai por mensagens. |
| `WHATSAPP_FLOW_TD_MODO`        | Opcional. `draft` para testar o formulário ainda em rascunho.                           |

No painel da Meta, a URL do webhook é `<CONVEX_SITE_URL>/whatsapp/webhook`, com assinatura do campo `messages`. Também é preciso pedir a aprovação do modelo de aviso `nova_mensagem_equipe` (categoria "Utilidade", idioma português do Brasil) com **exatamente** este texto, que é o mesmo de `TEXTO_MODELO_AVISO` em `convex/canal.ts`:

> Oi, tudo bem? Você tem uma nova mensagem da equipe! Por favor, escreva uma mensagem para te enviarmos a resposta da equipe.

O WhatsApp envia o texto cadastrado na Meta; o do código só aparece no histórico da conversa no site. Se mudar um, mude o outro.
