# Fase 03 — Proposta revisada

Registro da proposta aprovada em 01/12/2026. Para a execução, consultar o [plano final](phase-03-videos.md) e o [progresso](progress.md).

**Objetivo.** Permitir que o dono de um canal envie um vídeo de até 10 GB, retome a transferência, acompanhe o processamento e reproduza ou baixe o resultado. [Contexto e requisitos](context.md) · [Decisões e alternativas](../../decisions/technical-decisions-phase-03-videos.md)

## Ordem de implementação e aceite

| Passo | Depende de | Trabalho previsto | Critério de aceite |
|---|---|---|---|
| SI-03.1 · Infraestrutura | Fases 01–02 | Adicionar MinIO com bucket privado, Redis persistente, processo worker com FFmpeg/ffprobe e verificações de prontidão ao Compose. Configurar endpoint S3 interno pelo nome do serviço e endpoint assinado alcançável pelo cliente. | Partes assinadas funcionam fora do container. API e worker acessam os mesmos objetos e a mesma fila. As credenciais ficam em variáveis locais. |
| SI-03.2 · Persistência | Fases 01–02 | Criar entidade Video, sessão de upload, outbox e migrations reversíveis. Resolver canal pelo JWT e criar URL curta a partir do ID. | FK impede canal inexistente. Dois vídeos de mesmo título recebem URLs distintas. Aplicar, reverter e reaplicar a migration preserva as tabelas da base. |
| SI-03.3 · Iniciar e retomar | 1, 2 | Gravar DRAFT, abrir multipart, assinar partes sob demanda e listar partes confirmadas. Idempotência da criação por usuário e chave. Recuperar sessão interrompida e abortar uploads vencidos. | O rascunho existe antes da primeira parte. Após perder conexão, o cliente reenvia apenas as partes ausentes. O corpo do vídeo vai direto para o MinIO. |
| SI-03.4 · Concluir e enfileirar | 1, 2, 3 | Validar as partes reais. Completar objeto, conferir tamanho, persistir transição e evento, despachar a fila. Serializar finalizações concorrentes. | Duas conclusões iguais produzem um processamento lógico. Se o processo cair entre storage, banco e fila, a repetição ou a reconciliação recupera o vídeo. |
| SI-03.5 · Processar | 1, 2, 4 | Consumir o evento, validar mídia, extrair metadados e thumbnail, disponibilizar MP4 para reprodução. Registrar tentativa, resultado e falha terminal. | READY somente quando mídia, metadados e thumbnail estiverem legíveis. Arquivo inválido chega a ERROR. Falha temporária admite retomada sem duplicar resultados. |
| SI-03.6 · Consultar e ler | 2, 5 | Expor status, thumbnail, streaming por intervalo e download do original. Aplicar autorização e isolamento de rascunhos. | O cliente busca bytes específicos, inicia reprodução antes do fim e baixa o original íntegro. Título e nome de arquivo não alteram a URL. |
| SI-03.7 · Aceite e regressão | 3–6 | Executar o fluxo com mídia real, o ensaio de 10 GB, regressão das fases anteriores, OpenAPI, TypeScript e lint. | Registrar comandos, medições e resultados por SI em `progress.md` durante a implementação. |

## Modelo, estados e recuperação

| Registro | Campos e restrições previstos |
|---|---|
| `videos` | `id uuid PK`, `channel_id uuid FK`, título, estado técnico, chaves privadas do original/reprodução/thumbnail, tamanho em bytes (bigint), duração em ms, largura, altura, contêiner, codecs, motivo de falha, identificador da tentativa e timestamps. Índice por canal. |
| `video_uploads` | `video_id` único e FK, chave de idempotência única por dono, impressão dos parâmetros iniciais, uploadId do storage, bytes esperados, estado da sessão, expiração e chave do objeto. Persistir os identificadores necessários à reconciliação. |
| `video_outbox` | ID de evento, FK do vídeo, tipo e versão, instante de criação/envio, tentativas. Restrição única em (video_id, tipo, versão). Índice de eventos pendentes. |

DRAFT é criado antes da assinatura. A conclusão comprovada permite DRAFT → PROCESSING. O worker encerra em READY ou ERROR. Sessão vencida tem estado EXPIRED e mantém o rascunho consultável, sem acesso à mídia. O estado técnico READY mantém o vídeo como rascunho de publicação.

Se abrir o multipart falhar, repetir a mesma chave de criação recupera o rascunho. Um multipart aberto antes de a sessão ser gravada pode ficar órfão e será abortado na limpeza. Se o MinIO já concluiu o objeto quando a API reinicia, reconciliar por chave exclusiva e tamanho antes da transação. Se o commit ocorreu, mas o envio à fila falhou, o despachante retoma a outbox. Se a fila reenviar após o READY, o consumidor encerra sem escrever novamente. Chaves temporárias de uma tentativa interrompida são recolhidas após verificar que nenhum vídeo as referencia.

## Contratos de API propostos

Todas as rotas abaixo recebem Bearer JWT. O segmento `:id` é a representação pública curta do UUID. URLs externas de PUT são temporárias e assinadas para uma única parte. O status devolve apenas links estáveis da API.

| Método e caminho | Entrada | Resposta de sucesso |
|---|---|---|
| POST /videos/uploads | `Idempotency-Key`, título, tipo declarado e bytes | 201 com `id`, `status: DRAFT`, tamanho de parte e Location para o vídeo. Repetição idêntica recupera a mesma sessão (200). |
| POST /videos/:id/upload/parts | Lista limitada de números de parte | 200 com número, URL PUT e expiração por parte. |
| GET /videos/:id/upload/parts | Sessão do dono | 200 com partes confirmadas, ETags, tamanhos e validade para retomada. |
| POST /videos/:id/upload/complete | Lista ordenada de números e ETags | 202 com ID e link de status. Repetição de conclusão aceita devolve o mesmo recurso. |
| GET /videos/:id | ID do vídeo | 200 com estado, motivo estável em ERROR e, em READY, duração, metadados e links de mídia. |
| GET /videos/:id/thumbnail | Vídeo READY | 200 image/jpeg. |
| GET /videos/:id/stream | Range opcional | 200 com fluxo integral ou 206 com intervalo, Content-Length, Accept-Ranges e Content-Range. |
| GET /videos/:id/download | Vídeo READY | 200 com Content-Disposition attachment e tamanho do original. |

**Autorização.** Anônimo ou token inválido recebe 401 do guard existente. O dono pode iniciar upload e consultar status. Alterações da sessão exigem DRAFT e sessão válida. A mídia exige READY. Outro canal recebe 404 nas rotas de um vídeo, inclusive em posse de sua URL. O worker usa credenciais de serviço internas e só pode processar itens da fila.

**Catálogo de erros.** Manter o envelope de domínio `{statusCode, error, message}` e o 400 `VALIDATION_ERROR` da base para DTOs inválidos. Propor 404 `VIDEO_NOT_FOUND`, 409 `VIDEO_NOT_READY`, `UPLOAD_PARTS_MISMATCH` ou `IDEMPOTENCY_CONFLICT`, 410 `UPLOAD_EXPIRED`, 413 `VIDEO_TOO_LARGE` e 415 `VIDEO_FORMAT_UNSUPPORTED` para tipo declarado incompatível. Um intervalo fora do objeto devolve 416 com `Content-Range: bytes */N`. Para múltiplos intervalos, ignorar Range e devolver 200 completo. Após o aceite assíncrono, mídia corrompida aparece no status como ERROR com motivo `INVALID_MEDIA`.

**Mensagem de fila.** Fila `video-processing`, evento `video.upload.completed.v1`, payload `{eventId, videoId, version: 1}`. O worker lê as chaves no banco. Registrar videoId, eventId, tentativa, duração e resultado, sem expor URL assinada ou token. Medir idade da outbox, tempo em fila, falhas e uso de disco temporário.

## Testes previstos

| Passo e camada | Arquivo previsto | Cenários e evidência |
|---|---|---|
| 1 · configuração e DI | `videos.module.spec.ts`, `video-worker.module.spec.ts`, `storage.integration-spec.ts` | Módulos compilam, configuração obrigatória é validada, PUT assinado no endpoint do cliente, bucket privado, reconexão à fila. |
| 2 · integração PostgreSQL | `video-migrations.integration-spec.ts`, `video.entity.integration-spec.ts` | Aplicar/reverter em banco descartável, verificar tipos, FK, unicidade, idempotência e associação ao canal certo. |
| 3 · unitário e integração | `video-uploads.service.spec.ts`, `video-uploads.integration-spec.ts` | Zero, limite e limite + 1 byte, número/ETag inválido, expiração e renovação de URL, partes reais em MinIO, retomada após desconexão, requisição concorrente com a mesma chave. |
| 4 · integração | `video-dispatch.integration-spec.ts` | Retirar e restabelecer Redis, repetir finalização após o objeto já existir, entregar evento em duplicidade e confirmar apenas uma transição efetiva. |
| 5 · unitário e integração | `video-processing.service.spec.ts`, `video-worker.integration-spec.ts` | MP4 conhecido em storage real, worker/Redis/FFmpeg reais. Verificar duração com tolerância de um frame, dimensões e JPEG decodificável. Incluir arquivo ilegível, áudio sem vídeo, falha transitória, tentativa antiga e limpeza de temporários. |
| 6 · E2E com Supertest | `test/videos.e2e-spec.ts` | Autenticar dois donos, enviar partes diretamente ao MinIO, concluir, consultar com espera limitada até READY, ler thumbnail e validar SHA-256 do download. Exercitar 401/404/409/410/413/415/416 e erro assíncrono. Comparar bytes iniciais, sufixo e intervalo aberto com o objeto de reprodução. |
| 7 · capacidade | Ensaio local documentado em `progress.md` | Enviar mídia MP4 válida de exatamente 10.000.000.000 bytes, registrar partes e bytes aceitos, interromper/retomar, acompanhar até READY. Em paralelo, sondar uma rota leve a cada segundo, registrar falhas, p95 antes/durante e pico de memória da API via Docker. Proposta de aceite local: zero timeouts em 2 s, p95 durante ≤ máximo entre 500 ms e 2× a referência, aumento de RSS da API < 256 MiB. Registrar máquina e espaço para original, temporários e reprodução. |
| 7 · regressão | Suítes existentes e OpenAPI | Banco e bucket descartáveis, Redis isolado. Rodar `npm test -- --runInBand`, `npm run test:e2e -- --runInBand`, `npx tsc --noEmit`, `npm run lint` e conferir exportação OpenAPI. Isolar o teste herdado de migrations em banco vazio. |

**Evidência de reprodução.** Usar um MP4 com índice originalmente no fim. Solicitar somente os primeiros bytes do arquivo de reprodução e decodificar o primeiro frame antes de transferir o arquivo inteiro. Uma resposta 206 isolada comprova Range, mas não comprova esse critério de reprodução.

**Entregáveis após aprovação.** Plano canônico validado, código do backend e do worker, migration, Compose, testes, instruções locais e registro do que passou em cada SI. Os testes acima são previstos para a implementação.
