# phase-03-videos — Progress

**Status:** completed
**SIs:** 7/7 completed

Planejamento aprovado em 01/12/2026. O backend local recebe, retoma e conclui uploads multipart. A outbox entrega os eventos ao worker, que valida a mídia, extrai metadados e gera thumbnail e cópia de reprodução. As rotas privadas de consulta, streaming Range e download estão implementadas e validadas. [Plano final](phase-03-videos.md)

### SI-03.1 — Infraestrutura

- **Status:** completed
- **Tests:** 17/17 nos quatro arquivos do passo. Na regressão do backend, 157/157 testes unitários e de integração (incluem os 17) e 52/52 E2E passaram. O teste herdado de migrations rodou primeiro em um banco exclusivo vazio. TypeScript e ESLint nos arquivos TypeScript do passo passaram.
- **Observations:**
  - Em 01/12/2026, `docker compose up --build -d --wait` subiu MinIO, Redis e video-worker com healthchecks. O inicializador do bucket terminou com código 0 e a API respondeu HTTP 200. A imagem do MinIO foi compilada da release oficial `RELEASE.2025-10-15T17-29-55Z`, revisão `9e49d5e7a648`, porque os registros consultados recusaram o pull da imagem.
  - `python test/check-video-storage.py` enviou uma parte por URL assinada do Windows para `127.0.0.1:9000` (HTTP 200). A API concluiu o multipart. O worker recuperou os mesmos 21 bytes pelo endpoint interno `minio:9000`. O GET anônimo do objeto retornou 403. O ensaio removeu o objeto.
  - Redis confirmou `appendonly=yes` e `maxmemory-policy=noeviction`. A fila BullMQ conservou um job concluído após `docker compose restart redis`; na sequência, o mesmo worker consumiu outro `infra.check` e confirmou o acesso ao bucket.
  - No container do worker, FFmpeg 5.1.9 gerou um quadro de teste. O ffprobe 5.1.9 identificou H.264 e 64 × 48 pixels. Essa verificação exercita os binários da imagem.
  - O ESLint global, executado sem correção automática, apontou 148 erros e 40 avisos. A comparação com o código de `8459b2f`, usando as mesmas dependências e regras, apontou 150 erros e 40 avisos. A pendência é da base.

### SI-03.2 — Persistência

- **Status:** completed
- **Tests:** 8/8 nos dois arquivos do passo. Regressão do backend em PostgreSQL 17 com `npm test -- --runInBand` (165/165, incluindo os oito) e `npm run test:e2e -- --runInBand` (52/52). TypeScript e ESLint passaram nos respectivos escopos de compilação e arquivos alterados. O lint global permanece com os 148 erros e 40 avisos registrados no SI-03.1.
- **Observations:**
  - Em 01/12/2026, a migration `CreateVideoPersistence1796167800000` criou `videos`, `video_uploads` e `video_outbox` no banco local `streamtube`. O TypeORM confirmou que o esquema corresponde às entidades.
  - Em banco descartável, os testes aplicaram, reverteram e reaplicaram a migration, conferiram a remoção dos tipos na reversão e preservaram um usuário e seu canal. As suítes de migrations agora usam bancos exclusivos para proteger as tabelas e chaves estrangeiras das demais suítes.
  - O rascunho usa o canal associado ao `sub` do JWT. Os testes cobriram canal inexistente, vídeos de mesmo título com URLs curtas distintas, estabilidade após renomeação e nova tentativa em caso de colisão de UUID.
  - O PostgreSQL recusou sessão de outro canal, segunda sessão do mesmo vídeo, chave de idempotência concorrente no mesmo canal e evento duplicado de outbox. Aceitou a mesma chave para outro canal e o tamanho de 10.000.000.000 bytes. Uma falha na sessão reverteu também o rascunho na transação de teste.

### SI-03.3 — Iniciar e retomar

- **Status:** completed
- **Tests:** 14/14 unitários e de integração do upload e 2/2 E2E HTTP do passo. Regressão completa do backend em Docker com `npm test -- --runInBand` (179/179) e `npm run test:e2e -- --runInBand` (54/54), incluindo os testes do passo. Build, TypeScript, exportação OpenAPI e ESLint dos arquivos alterados passaram. O lint global permanece com 148 erros e 40 avisos herdados.
- **Observations:**
  - Em 01/12/2026, duas criações concorrentes com a mesma chave produziram um rascunho, uma sessão e um único multipart no MinIO. A primeira criação respondeu 201, a repetição idêntica 200 e a reutilização com parâmetros diferentes 409. Uma falha simulada após abrir o multipart e antes de gravar o identificador foi recuperada na repetição.
  - No ensaio a partir do Windows, o cliente enviou 16 MiB ao MinIO e interrompeu o segundo PUT após transmitir 1.024 bytes. A consulta listou somente a primeira parte com o ETag original. O cliente pediu outra assinatura para a segunda parte e reenviou apenas 65.536 bytes. Ao final, ambas apareceram na listagem. O ensaio usou banco de teste, abortou o multipart e removeu os dados temporários.
  - O MinIO recusou com 403 um PUT cujo tamanho diferia do assinado. A API limitou as assinaturas a 15 minutos e ao tempo restante da sessão de 24 horas. O teste de expiração confirmou 410, aborto no storage e preservação do rascunho. Os testes HTTP confirmaram 401 sem JWT e 404 para outro canal.
  - A listagem respeita a indicação de última página do MinIO mesmo quando ela inclui o marcador zero. Os três contratos HTTP constam do OpenAPI e o fluxo do cliente está no README do backend.

### SI-03.4 — Concluir e enfileirar

- **Status:** completed
- **Tests:** 5 testes de integração do despacho e 1 novo E2E do endpoint passaram. A regressão do backend passou com 184/184 testes unitários e de integração e 55/55 E2E. Build, TypeScript, exportação OpenAPI e lint dos arquivos alterados passaram. O lint global manteve os 148 erros e 40 avisos anteriores.
- **Observations:**
  - Em 01/12/2026, a API conferiu quantidade, ordem, tamanhos e ETags contra o MinIO e verificou o tamanho do objeto final. Em um teste com duas partes, a leitura de dois bytes na divisa confirmou a ordem do conteúdo. ETag e tamanho divergentes deram 409.
  - A migration `RecordVideoCompletionParts1796169000000` registra no PostgreSQL o manifesto validado antes de concluir no MinIO. Após uma queda simulada entre a gravação do objeto e o commit, a reconciliação recuperou a sessão e gravou, na mesma transação, o estado `PROCESSING` e um evento de outbox. O TypeORM confirmou o esquema do banco local.
  - No [ensaio de queda real do Redis](../../../nestjs-project/test/check-video-outbox-recovery.py), o container de teste foi parado. Duas conclusões simultâneas responderam 202 para o mesmo vídeo. O banco manteve um único evento pendente mesmo após uma tentativa de despacho. Ao religar o Redis, o despachante marcou o envio e apareceu exatamente um job em espera, com o ID e o conteúdo do evento original. Os recursos temporários foram removidos.
  - A integração também confirmou a deduplicação após perda da confirmação de envio e a reposição de um job ausente no Redis. Os jobs de mídia aguardam em `video-processing`. O worker usa `video-infra` para as verificações de infraestrutura.

### SI-03.5 — Processar

- **Status:** completed
- **Tests:** 22 novos testes do processamento passaram, além da compilação do módulo e da migration reversível. Regressão com 206/206 testes unitários e de integração (33 suítes) e 55/55 E2E (4 suítes), em Docker com PostgreSQL, MinIO, Redis, FFmpeg e ffprobe. Build, TypeScript e lint dos arquivos alterados passaram. O lint global mantém 148 erros e 40 avisos herdados, já registrados no SI-03.1.
- **Observations:**
  - Em 01/12/2026, o worker passou a consumir `video-processing`, com concorrência 1 e conexão Redis capaz de reconectar. O healthcheck inclui o PostgreSQL e ambos os consumidores. A migration `VideoProcessingAttempts1796169623583` foi aplicada ao banco local e mantém o contador de tentativas mesmo se o Redis perder o job.
  - MP4s H.264 conhecidos, com e sem AAC, atingiram READY com 2.000 ms e 160 × 120 pixels. Os testes conferiram duração com tolerância de um frame, JPEG decodificável, moov antes de mdat na reprodução faststart e SHA-256 original preservado. Arquivo ilegível, áudio sem vídeo, codec MPEG-4 não aceito e MP4 truncado terminaram em ERROR/INVALID_MEDIA na primeira tentativa.
  - A falha transitória foi injetada na fronteira de upload do storage após a gravação da reprodução. O BullMQ real repetiu e concluiu na segunda tentativa, deixando somente os dois artefatos promovidos. Uma falha persistente na fronteira de download terminou na terceira tentativa e preservou o job falho. Nos testes, a espera exponencial usa base de 100 ms; o produtor real usa 1 segundo. O teste de timeout executou e encerrou FFmpeg real.
  - A sobreposição de duas tentativas confirmou que tanto uma escrita tardia quanto uma falha tardia da tentativa antiga preservam o READY da nova. A reentrega após READY não reprocessou o vídeo. A reposição de job com três tentativas já registradas não reiniciou o limite. A reconciliação recuperou a falha terminal sem confirmação no banco e a varredura removeu objetos, multipart e diretório órfãos, preservando os arquivos referenciados.
  - O [ensaio HTTP com o worker em execução](../../../nestjs-project/test/check-video-processing.ts) passou com criação 201, PUT assinado 200, conclusão 202, despacho pela outbox, job concluído e vídeo READY. Seus registros e arquivos foram removidos. O worker recompilado está saudável no Docker.
  - Comandos de regressão executados na imagem do worker com o diretório do backend montado e `DB_NAME=DB_DATABASE=streamtube_si034_test`: `npm test -- --runInBand --silent` e `npm run test:e2e -- --runInBand --silent`. O README documenta a reprodução com banco exclusivo. Sem commit, publicação ou envio. SI-03.6 e SI-03.7 continuam pendentes.

### SI-03.6 — Consultar e ler

- **Status:** completed
- **Tests:** 14 casos unitários de Range e 6 testes HTTP com mídia real passaram. Regressão: 220/220 unitários/integração e 61/61 E2E. TypeScript, build, lint global e exportação OpenAPI passaram.
- **Observations:**
  - Status, thumbnail, stream e download exigem JWT do dono. As respostas cobrem 401/404/409/416, falha assíncrona sem links e metadados sem chaves internas. Intervalos inicial, aberto e sufixo correspondem aos bytes do objeto. Múltiplos intervalos retornam o arquivo completo.
  - O primeiro frame foi decodificado a partir dos primeiros 8.192 bytes, antes de obter o arquivo inteiro. O download do original preservou SHA-256, e o JPEG foi decodificado pelo FFmpeg.
  - O pipeline usa backpressure e AbortSignal na desconexão. Foram definidos limites por rota para assinatura em lotes (60/min), consulta de estado (60/min) e Range (120/min), mantendo os limites de autenticação da base.

### SI-03.7 — Aceite e regressão

- **Status:** completed
- **Tests:** 220/220 unitários/integração, 61/61 HTTP, build, TypeScript, lint e OpenAPI passaram. Ensaio de 10 GB e inicialização do zero aprovados.
- **Observations:**
  - O ensaio transferiu 10.000.000.000 bytes em 597 partes, com interrupção e retomada da segunda parte, terminou READY e confirmou hash idêntico no download. Consulte acceptance.md para medições e limites da fixture.
  - Lint global foi corrigido sem desabilitar regras: zero erros e 23 avisos de tipos nos mocks herdados. Os registros históricos de 148 erros nos passos anteriores descrevem o estado da base naquele momento; essa pendência foi resolvida na revisão final.
  - A execução em uma cópia nova dos arquivos, sem node_modules/dist/.env existentes, criou volumes e banco novos, instalou 1.063 pacotes pelo lockfile, aplicou cinco migrations, iniciou worker saudável, compilou a API e completou o fluxo HTTP até READY. A API usa volume de dependências gravável pelo usuário node; essa permissão foi corrigida após o primeiro ensaio de instalação retornar EACCES.
  - Foram consolidados AGENTS.md, skill equivalente e MCP para Codex. A publicação segue feature → dev → main após os testes, com autoria autorizada somente para o commit deste desafio.
