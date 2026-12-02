# Fase 03 — Relatório de aceite

Execução local em 01/12/2026 (America/Sao_Paulo; logs UTC atravessam 02/12).

## Funcionalidade e regressão

- 220/220 testes unitários e de integração em 34 suítes.
- 61/61 testes HTTP em cinco suítes, incluindo regressão de autenticação e canais.
- Build, `npx tsc --noEmit`, `npm run lint` e `npm run openapi:export`: código zero. Lint: zero erros, 23 avisos de tipos nos mocks herdados, sem desabilitar regras.
- Migrations reversíveis em bancos exclusivos. As três novas migrations criam persistência, manifesto de conclusão e contador durável de tentativas.
- Testes reais de MinIO/BullMQ/FFmpeg cobrem upload, idempotência, retomada, Redis indisponível, reentrega, falhas e três tentativas, limpeza e proteção contra escrita de tentativa antiga.
- Leitura: JWT do dono, 401/404/409/416, Range inicial/aberto/sufixo, JPEG decodificável, download íntegro e primeiro frame decodificado usando somente 8.192 bytes de faststart.

## Capacidade de 10 GB

Comando: `python test/run-video-capacity.py`, após build e inicialização da stack. PostgreSQL/API/Redis/worker isolados do ambiente normal, mesmo MinIO com prefixo exclusivo. Recursos do ensaio removidos ao terminar.

| Medição | Resultado |
|---|---|
| Original, objeto e download | 10.000.000.000 bytes |
| Partes | 597, blocos de 16 MiB e última parte menor |
| Retomada | Segundo PUT interrompido após 1.024 bytes; primeira parte e ETag preservados |
| Resultado | READY, H.264, 160 × 120, 2.000 ms |
| Tempo de upload | 53,244 s |
| Tempo até fim do download | 117,090 s |
| p95 da rota leve antes / durante | 23,700 / 14,326 ms |
| Timeouts em 2 s | 0 |
| RSS da API antes / pico | 195.117.056 / 353.693.696 bytes |
| Crescimento de RSS | 158.576.640 bytes (151,23 MiB), abaixo de 256 MiB |
| Amostras de memória | 118 |
| SHA-256 original e download | `7945e58573618572c913e513cf4dbe6e2f9a1d09691a716d6b84c93b4fbd7494` |

Máquina: Windows com Docker Desktop/WSL, AMD Ryzen 5 5600 (12 processadores lógicos), aproximadamente 16 GiB de RAM. O host tinha aproximadamente 45 GiB livres antes dos ensaios; o filesystem virtual do Docker reportava aproximadamente 1 TB livre, o que não substitui a checagem do espaço físico do host. Reserve 35 GB ou mais para mídia e temporários.

A fixture é um MP4 válido curto, com box `free` até 10 GB. Todos os bytes foram transmitidos e armazenados; ela não representa dez gigabytes de quadros comprimidos nem mede a capacidade de transcodificação de mídia longa. O worker faz remux de H.264, não transcodificação para vários perfis.

O primeiro ensaio registrou um timeout e crescimento de RSS de 262,18 MiB em uma medição que incluía a inicialização da API. O driver foi corrigido para esperar HTTP 200 e estabilizar a aplicação antes da referência. Os limiares aprovados não foram alterados; a tabela mostra a repetição com a API pronta. Não houve alteração de implementação para mascarar os resultados.

## Portabilidade para Codex

AGENTS na raiz/backend, skill streamtube-workflow e configuração de projeto Context7/PostgreSQL. O cliente JSON-RPC verificou initialize, tools/list e consulta somente de leitura retornando videos, video_uploads e video_outbox. Nenhuma senha foi incluída na configuração. Context7 foi consultado para AWS SDK v3 e BullMQ; diferenças de versão estão em library-refs.md.

## Reproduzir

Siga [README do backend](../../../nestjs-project/README.md). Os testes que precisam de FFmpeg usam a imagem video-worker e banco exclusivo. O relatório local bruto de capacidade é ignorado pelo Git.

## Limites do escopo

Backend da Fase 03. READY permanece privado ao dono. Publicação, player do frontend, compartilhamento anônimo, HLS, outros codecs e múltiplas qualidades pertencem a etapas posteriores.


## Execução do zero

Uma cópia nova somente dos arquivos versionáveis foi executada com projeto Compose exclusivo, novos volumes e banco vazio, sem publicar portas para evitar conflito com o ambiente existente. Foram instaladas as dependências pelo lockfile (1.063 pacotes), aplicadas as cinco migrations, iniciado o worker com healthcheck e compilada/iniciada a API. O ensaio HTTP real confirmou 201 → PUT 200 → 202 → outbox → worker READY, com 2.000 ms, 160 × 120, H.264, JPEG e reprodução. A primeira tentativa revelou EACCES no volume de dependências; Dockerfile.dev passou a preparar esse diretório para node, e o Compose passou a usar volume nomeado. A repetição completa passou. Os containers, volumes e banco exclusivos de verificação foram removidos depois.
