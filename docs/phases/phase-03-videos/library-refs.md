---
libs:
  "@aws-sdk/client-s3": {version: "3.x", context7_id: "/aws/aws-sdk-js-v3", fetched_at: "2026-12-01"}
  "@aws-sdk/s3-request-presigner": {version: "3.x", context7_id: "/aws/aws-sdk-js-v3", fetched_at: "2026-12-01"}
  "bullmq": {version: "5.x", context7_id: "/taskforcesh/bullmq", fetched_at: "2026-12-01"}
  "@nestjs/bullmq": {version: "compatível com Nest 11", context7_id: "/nestjs/bull", fetched_at: "2026-12-01"}
sources_mtime:
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-01T23:17:26+00:00"
---

# Fase 03 — Referências usadas no planejamento

Consulta em 01/12/2026. Para as três primeiras linhas, usei o MCP público do Context7, com resolução de ID e consulta de documentação. As versões abaixo identificam as famílias avaliadas. O lockfile da implementação deverá registrar as versões exatas compatíveis com Nest 11 e o Node do container.

| Dependência ou protocolo | Fonte | Aplicação e limite |
|---|---|---|
| AWS SDK for JavaScript v3, client-s3 e s3-request-presigner | Context7 `/aws/aws-sdk-js-v3` · [Multipart S3](https://docs.aws.amazon.com/AmazonS3/latest/userguide/mpuoverview.html) | Endpoint customizado e forcePathStyle. Usar CreateMultipartUpload, UploadPart assinado, ListParts, CompleteMultipartUpload e AbortMultipartUpload. Validar as operações e os ETags contra o MinIO real. |
| BullMQ 5 | Context7 `/taskforcesh/bullmq` · [Idempotência](https://docs.bullmq.io/patterns/idempotent-jobs) · [Retentativas](https://docs.bullmq.io/guide/retrying-failing-jobs) | O jobId deduplica enquanto o job existe. A remoção do job exige proteção durável no banco. Retentar falhas transitórias com backoff. |
| @nestjs/bullmq para NestJS 11 | Context7 `/nestjs/bull` · [Filas no Nest](https://docs.nestjs.com/techniques/queues) | Registrar fila nomeada e conexão Redis, separar processo HTTP e consumidor. Confirmar peer dependencies antes de instalar. |
| FFmpeg e ffprobe | [FFmpeg](https://ffmpeg.org/ffmpeg.html) · [ffprobe](https://ffmpeg.org/ffprobe.html) · [Formato MOV/MP4](https://ffmpeg.org/ffmpeg-formats.html#mov_002c-mp4_002c-ismv) | Inspecionar streams e duração em JSON, extrair um frame, testar faststart na imagem do worker. Fixar a versão junto à imagem escolhida. |
| S3 GetObject e HTTP | [GetObject](https://docs.aws.amazon.com/AmazonS3/latest/API/API_GetObject.html) · [RFC 9110, Range](https://www.rfc-editor.org/rfc/rfc9110.html#name-range) | Solicitar um intervalo por leitura, conferir Content-Range e Content-Length e propagar cancelamento. |
| MinIO | [Repositório oficial](https://github.com/minio/minio) | Exercitar o caminho interno por nome do serviço e a assinatura para o host do cliente. Fixar imagem ou build reproduzível e validar em Compose. |

## Verificação na implementação SI-03.5

Em 01/12/2026, o MCP público do Context7 retornou as regras de conexão de consumidores e `UnrecoverableError` de BullMQ 5.81.5. O lockfile instalado usa 5.81.6. As assinaturas foram conferidas pelo TypeScript e pelo consumidor real. FFmpeg/ffprobe 5.1.9 da imagem executaram os comandos de probe JSON, decodificação, JPEG e remux faststart dos testes. Fontes complementares oficiais: [retentativas BullMQ](https://docs.bullmq.io/guide/retrying-failing-jobs), [ffprobe](https://ffmpeg.org/ffprobe.html) e [muxer MP4](https://ffmpeg.org/ffmpeg-formats.html#mov_002c-mp4_002c-ismv).

## Verificação SI-03.6 e port Codex

Em 01/12/2026, Context7 `/aws/aws-sdk-js-v3` confirmou GetObject com Body em fluxo, Range e cancelamento. O lockfile usa AWS SDK 3.1183.0. As APIs foram conferidas por TypeScript e pelos testes reais de MinIO. O port Codex foi conferido contra a documentação oficial de AGENTS.md, skills e MCP: https://developers.openai.com/codex/guides/agents-md, https://developers.openai.com/codex/skills e https://developers.openai.com/codex/mcp.
