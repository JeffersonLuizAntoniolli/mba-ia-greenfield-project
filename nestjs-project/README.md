# StreamTube — Backend da Fase 03

API NestJS com PostgreSQL, MinIO, Redis/BullMQ e worker FFmpeg/ffprobe.

## Project setup

### Infraestrutura local de vídeos

Na pasta `nestjs-project`, copie `.env.example` para `.env` em um checkout novo. Em um ambiente existente, acrescente as variáveis de vídeo ao arquivo local. Defina `S3_ACCESS_KEY` e `S3_SECRET_KEY` com valores privados (mínimos de 3 e 8 caracteres, respectivamente). Essas credenciais administram a instância MinIO de desenvolvimento.

```sh
docker compose up --build -d db mailpit minio redis storage-init nestjs-api
docker compose exec nestjs-api npm ci
docker compose exec nestjs-api npm run migration:run
docker compose up -d --wait video-worker
docker compose exec -d nestjs-api npm run start:dev
docker compose ps -a
```

O serviço `storage-init` prepara o bucket privado e termina com código 0. O worker verifica a conexão com a fila e o bucket em seu healthcheck. O Redis usa AOF e `noeviction`. Os dados do Redis e do MinIO ficam em volumes nomeados. As migrations devem rodar antes do worker em um banco vazio. O container da API usa o comando de espera da base; o último comando inicia o servidor em segundo plano.

A API e o worker usam `S3_ENDPOINT=http://minio:9000` dentro do Docker. O cliente usa o endereço local de `S3_PUBLIC_ENDPOINT` na URL assinada. Com a API em execução, rode `python test/check-video-storage.py` no host para enviar uma parte, completar o objeto, comparar os bytes no worker e conferir a resposta 403 à leitura anônima. O teste remove o objeto ao terminar.



## Compile and run the project

### Enviar partes de um vídeo e retomar a transferência

1. Com o JWT do dono do canal, envie `POST /videos/uploads` com o cabeçalho `Idempotency-Key` e, por exemplo, `{"title":"Aula","contentType":"video/mp4","sizeBytes":16777220}`. A primeira resposta é 201 e traz o ID público do rascunho. Uma repetição idêntica recupera a sessão com 200. Reutilizar a chave para outros parâmetros retorna 409.
2. Envie `POST /videos/{id}/upload/parts` com o mesmo JWT e `{"partNumbers":[1,2]}`. Cada item informa URL, tamanho exato e validade. Envie cada bloco diretamente à sua URL com PUT e o `Content-Length` indicado. Nesse exemplo, a primeira parte tem 16 MiB e a segunda tem 4 bytes. Guarde o ETag.
3. Após uma interrupção, consulte `GET /videos/{id}/upload/parts` com o JWT. Compare os números confirmados com `1..partCount` e peça novas URLs somente para os ausentes. Cada URL vale até 15 minutos, limitada pela validade de 24 horas da sessão. A API aborta uploads vencidos em segundo plano e mantém o rascunho.

```bash
# development
$ docker compose exec nestjs-api npm run start

# watch mode
$ docker compose exec nestjs-api npm run start:dev

# production mode
$ docker compose exec nestjs-api npm run start:prod
```

### Concluir o upload

Envie `POST /videos/{id}/upload/complete` com o JWT do dono e a lista ordenada de todas as partes. Preserve as aspas do ETag devolvido pelo MinIO.

```json
{"parts":[{"partNumber":1,"etag":"\"etag-da-primeira-parte\""}]}
```

A API confere a lista do MinIO, conclui o multipart e verifica o tamanho final. A resposta é HTTP 202 com `id` e `statusUrl`. Uma repetição idêntica recupera a mesma resposta. Um manifesto divergente retorna 409. A consulta pelo link de status retorna DRAFT, PROCESSING, READY ou ERROR.

A transação que move o vídeo para `PROCESSING` também grava o evento em `video_outbox`. O despachante publica em `video-processing` usando o ID do evento como ID do job. O worker consome essa fila com concorrência 1. As sondas de infraestrutura usam a fila `video-infra`.

Com o Compose em execução, rode `docker compose exec nestjs-api npm run build` e `python test/check-video-outbox-recovery.py` nesta pasta para reproduzir a queda do Redis. O ensaio usa PostgreSQL, API e Redis de teste, verifica a entrega após a recuperação e remove seus recursos.

## Run tests

### Consultar, reproduzir e baixar

Todas as rotas usam `Authorization: Bearer <access_token>` do dono do canal. `GET /videos/{id}` traz estado, motivo de erro e, quando READY, metadados e links estáveis. Metadados `sizeBytes` e `durationMs` são strings para preservar a precisão de bigint.

| Rota GET | Resposta |
|---|---|
| `/videos/{id}/thumbnail` | JPEG gerado pelo worker |
| `/videos/{id}/stream` | MP4 faststart, 200 integral ou 206 com Range simples |
| `/videos/{id}/download` | MP4 original, attachment, sem alteração dos bytes |

Exemplo de Range: `bytes=0-8191`, `bytes=8192-` ou `bytes=-1024`. Intervalo impossível retorna 416 com `Content-Range: bytes */N`. Múltiplos intervalos são ignorados (200 integral). A resposta usa fluxo com backpressure e cancela a leitura do storage quando o cliente desconecta. Outro canal recebe 404; sem JWT, 401; antes de READY, mídia retorna 409. O bucket não permite leitura anônima.

O estado READY significa processamento concluído; o vídeo continua privado. Publicação e tela de reprodução pertencem a fases posteriores. O cliente deve usar fetch autenticado/MediaSource ou proxy autenticado; um elemento de vídeo simples não adiciona sozinho o Bearer JWT.

Swagger: defina `SWAGGER_ENABLED=true` no `.env` e abra `http://localhost:3000/api/docs`. O contrato versionado está em `openapi.json`.

### Qualidade e capacidade

```sh
docker compose exec nestjs-api npm run build
docker compose exec nestjs-api npx tsc --noEmit
docker compose exec nestjs-api npm run lint
docker compose exec nestjs-api npm run openapi:export
```

Para o ensaio de 10 GB, com a stack e o worker construídos, execute `python test/run-video-capacity.py` no host. Reserve pelo menos 35 GB livres no disco do Docker. O script cria banco, API, Redis e worker isolados; envia 597 partes, interrompe a segunda, retoma, aguarda READY e compara o SHA-256 do download. Os recursos e a mídia são removidos no encerramento. A medição local fica em `test/capacity-result.local.json` (ignorada pelo Git).

A fixture é um MP4 H.264 válido de dois segundos com box `free` até exatamente 10.000.000.000 bytes. Todos os bytes passam pelo upload, armazenamento e download. Esse ensaio mede capacidade de transferência e memória, e não o custo de decodificar dez gigabytes de quadros. Os testes com mídia conhecida cobrem codecs, duração, thumbnail e reprodução progressiva. Evidências consolidadas: [relatório de aceite](../docs/phases/phase-03-videos/acceptance.md).

### Processamento de vídeos — SI-03.5

Após atualizar o código, aplique as migrations e reconstrua o worker.

```sh
docker compose exec nestjs-api npm run migration:run
docker compose up -d --no-deps --build --wait video-worker
docker compose logs --tail=50 video-worker
```

O worker copia o original em fluxo para um diretório temporário exclusivo, exige espaço livre de 2,2 vezes o tamanho original mais 100 MiB, valida MP4/H.264 com AAC opcional e decodifica a mídia inteira antes de publicar os resultados. O ffprobe extrai duração em ms, dimensões e codecs. O FFmpeg gera JPEG de até 640 pixels de largura e uma cópia MP4 com faststart. O original permanece intacto. A cópia de reprodução também usa multipart ao subir ao MinIO, permitindo objetos maiores que 5 GB.

READY é gravado somente após confirmar os dois artefatos no storage. Cada tentativa usa chaves próprias e a atualização condicional impede uma tentativa antiga de promover seus arquivos. Arquivo inválido termina em ERROR com `INVALID_MEDIA`. Falhas transitórias têm até três tentativas totais, com espera exponencial de 1 e 2 segundos. O contador persiste no PostgreSQL mesmo se o job precisar ser recriado. Ao esgotar, o motivo é `PROCESSING_FAILED`, `PROCESSING_TIMEOUT` ou `INSUFFICIENT_DISK`, conforme a falha. O job falho fica no Redis para diagnóstico.

Transferências ao storage têm limite de 15 minutos, ffprobe de 1 minuto e cada execução de FFmpeg de 30 minutos. Os temporários são removidos no encerramento da tentativa. A varredura a cada minuto recolhe diretórios, objetos e multiparts de tentativas abandonadas, preservando a tentativa vigente e os artefatos referenciados pelo vídeo. Os logs identificam vídeo, evento, tentativa, duração e resultado. O healthcheck cobre Redis, MinIO, PostgreSQL e os dois consumidores.

Os testes de processamento precisam de FFmpeg e ffprobe. Execute-os na imagem do worker. No PowerShell, a partir desta pasta, crie um banco exclusivo uma vez e rode as suítes sequencialmente. O volume anônimo de dependências é removido com o container.

```powershell
docker compose exec db createdb -U streamtube streamtube_test
docker compose run --rm --no-deps -v "${PWD}:/home/node/app" -v /home/node/app/node_modules -e DB_NAME=streamtube_test -e DB_DATABASE=streamtube_test video-worker npm test -- --runInBand
docker compose run --rm --no-deps -v "${PWD}:/home/node/app" -v /home/node/app/node_modules -e DB_NAME=streamtube_test -e DB_DATABASE=streamtube_test video-worker npm run test:e2e -- --runInBand
```

O ensaio abaixo usa a API e o worker que estão rodando no Compose. Ele gera um MP4 de 2 segundos, cria usuário e canal de teste, envia o multipart por HTTP e espera o processamento real até READY. Ao terminar, remove os dados, o job e os arquivos de teste.

```powershell
docker compose run --rm --no-deps -v "${PWD}:/home/node/app" -v /home/node/app/node_modules video-worker npx ts-node test/check-video-processing.ts
```

Consulte abaixo as rotas de leitura e o ensaio de capacidade.

```bash
# unit tests
$ docker compose exec nestjs-api npm run test

# e2e tests
$ docker compose exec nestjs-api npm run test:e2e

# test coverage
$ docker compose exec nestjs-api npm run test:cov
```
