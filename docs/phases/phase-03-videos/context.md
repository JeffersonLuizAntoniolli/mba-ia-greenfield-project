---
kind: phase
name: phase-03-videos
sources_mtime:
  docs/project-plan.md: "2026-12-01T22:56:21+00:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-01T23:17:26+00:00"
  docs/decisions/technical-decisions-phase-02-auth.md: "2026-12-01T22:56:55+00:00"
  docs/decisions/technical-decisions-phase-01-configuracao-base.md: "2026-12-01T22:56:55+00:00"
  docs/phases/phase-02-auth/phase-02-auth.md: "2026-12-01T22:56:55+00:00"
---

# Fase 03 — Contexto

O desafio pede a continuação do backend do StreamTube. A base local é `feature/phase-03-videos` em `8459b2f`. O plano usa o fluxo de pesquisa, contexto, validação e construção de SIs das skills do repositório, com revisão humana antes da implementação. [Enunciado](https://plataforma.fullcycle.com.br/courses/a091b0fe-a5c6-4287-a3d3-1ec61defcfd3/420/224/266/conteudos?projeto=70&fase=296) · [Fase 03 no plano geral](../../project-plan.md) · [Pipeline de planejamento](../../../.claude/skills/plan-pipeline/SKILL.md)

## Decisions Index

| Ref | Source | Scope | Topic | Status | Decision | Libraries |
|---|---|---|---|---|---|---|
| phase-03-videos/TD-01 | phase | Backend | Multipart direto e retomável no MinIO | decided | A | @aws-sdk/client-s3, @aws-sdk/s3-request-presigner |
| phase-03-videos/TD-02 | phase | Backend | BullMQ 5, Redis e outbox PostgreSQL | decided | A | @nestjs/bullmq, bullmq |
| phase-03-videos/TD-03 | phase | Backend | Worker FFmpeg/ffprobe para MP4 H.264 | decided | A | FFmpeg, ffprobe |
| phase-03-videos/TD-04 | phase | Backend | URL curta estável e leitura limitada ao dono | decided | A | — |
| phase-03-videos/TD-05 | phase | Backend | Range pela API e download do original | decided | A | @aws-sdk/client-s3 |

## Capability Coverage

| Capacidade | Decisão | Passo que comprova |
|---|---|---|
| Serviço de armazenamento de arquivos (vídeos e thumbnails) | phase-03-videos/TD-01, phase-03-videos/TD-03 | SI-03.1, SI-03.5 |
| Serviço de processamento em segundo plano (filas) | phase-03-videos/TD-02, phase-03-videos/TD-03 | SI-03.4, SI-03.5 |
| Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance | phase-03-videos/TD-01 | SI-03.3, SI-03.7 |
| Pré-cadastro automático do vídeo como rascunho ao iniciar o upload | phase-03-videos/TD-01, phase-03-videos/TD-04 | SI-03.2, SI-03.3 |
| Processamento automático do vídeo após upload (extração de duração e metadados) | phase-03-videos/TD-03 | SI-03.5 |
| Geração automática de thumbnail a partir de um frame do vídeo | phase-03-videos/TD-03 | SI-03.5 |
| URL única por vídeo, sem conflito com outros vídeos | phase-03-videos/TD-04 | SI-03.2, SI-03.6 |
| Reprodução via streaming (sem necessidade de download completo) | phase-03-videos/TD-03, phase-03-videos/TD-05 | SI-03.5, SI-03.6 |
| Download do vídeo pelo usuário | phase-03-videos/TD-04, phase-03-videos/TD-05 | SI-03.6 |

## Decisions Detail

### phase-03-videos/TD-01

**Decision:** A — Multipart direto e retomável no MinIO.

**Libraries:** @aws-sdk/client-s3, @aws-sdk/s3-request-presigner

### phase-03-videos/TD-02

**Decision:** A — BullMQ 5, Redis e outbox PostgreSQL.

**Libraries:** @nestjs/bullmq, bullmq

### phase-03-videos/TD-03

**Decision:** A — Worker FFmpeg/ffprobe para MP4 H.264.

**Libraries:** FFmpeg, ffprobe

### phase-03-videos/TD-04

**Decision:** A — URL curta estável e leitura limitada ao dono.

**Libraries:** —

### phase-03-videos/TD-05

**Decision:** A — Range pela API e download do original.

**Libraries:** @aws-sdk/client-s3

## Decisões e convenções herdadas

- O guard global da Fase 02 fornece `request.user.sub`. Resolver o canal por `channels.user_id`, que é único. O cliente não escolhe o dono. [Guard](../../../nestjs-project/src/auth/guards/jwt-auth.guard.ts) · [Entidade Channel](../../../nestjs-project/src/channels/entities/channel.entity.ts)
- Usar migrations explícitas, relações e transações do TypeORM com PostgreSQL 17. Manter o formato de erros existente e documentar novos contratos no OpenAPI do backend. [Data source](../../../nestjs-project/src/database/data-source.ts) · [Filtro de domínio](../../../nestjs-project/src/common/filters/domain-exception.filter.ts) · [Decisões de autenticação](../../decisions/technical-decisions-phase-02-auth.md)
- Implementação futura em `nestjs-project/` e no Compose correspondente. Identificadores de API em inglês e documentação em português. O frontend, a publicação e edição de vídeos, o player e as interações sociais pertencem às próximas etapas.
- A fundação de IA para Codex (instruções da raiz e do backend, regras, skills e MCPs) integra a entrega do curso. Nesta revisão, as skills foram consultadas diretamente e o Context7 por MCP remoto. Conferir a portabilidade da configuração local e o acesso PostgreSQL antes da implementação. Uma consulta pontual não comprova essa configuração.
- A verificação anterior das fases 01 e 02 passou com isolamento do teste de migrations. Essa suíte remove tabelas, mas deixa um tipo enum existente. Usar banco descartável vazio para esse teste e separar os dados de desenvolvimento.

## Testes e leitura

O guia Nest orienta usar mocks nas fronteiras dos testes unitários, integrações com serviços reais, testes de compilação dos módulos DI e E2E com Supertest. Os arquivos e critérios de cada camada estão no [plano final](phase-03-videos.md). [Guia de testes Nest](../../../.claude/skills/testing-guide-nestjs-project/SKILL.md) · [Decisões desta fase](../../decisions/technical-decisions-phase-03-videos.md)
