---
kind: phase
name: phase-03-videos
status: clean
issue_count: 0
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-01T23:17:26+00:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-01T23:17:26+00:00"
issues:
  - {id: OQ-1, status: resolved, resolved_by: phase-03-videos/TD-01, summary: "Confirmar multipart, limite decimal e critérios locais de capacidade"}
  - {id: OQ-2, status: resolved, resolved_by: phase-03-videos/TD-02, summary: "Confirmar BullMQ com Redis e outbox durável"}
  - {id: OQ-3, status: resolved, resolved_by: phase-03-videos/TD-03, summary: "Confirmar perfil de mídia e política do worker"}
  - {id: OQ-4, status: resolved, resolved_by: phase-03-videos/TD-04, summary: "Confirmar autorização de leitura dos rascunhos"}
  - {id: OQ-5, status: resolved, resolved_by: phase-03-videos/TD-05, summary: "Confirmar streaming pela API e download do original"}
advisories: []
---

# Fase 03 — Validação do planejamento

A matriz do [contexto](context.md) cobre as nove capacidades do plano geral. Há um passo e um teste previsto para cada uma. A revisão confrontou o escopo com a Fase 04 (publicação) e a Fase 05 (player e acesso anônimo), o guard JWT, o vínculo de canal e a migration da base. [Plano final e testes](phase-03-videos.md) · [Decisões](../../decisions/technical-decisions-phase-03-videos.md)

## Resolved Issues

| Questão | Decisão aprovada | Efeito de mudar |
|---|---|---|
| OQ-1 · TD-01 | Upload direto e retomável, limite decimal de 10 GB e ensaio local mensurável conforme SI-03.7. | Alterar a unidade muda o limite aceito. Passar o upload pela API muda o perfil de carga. |
| OQ-2 · TD-02 | Usar BullMQ + Redis e outbox no PostgreSQL. | Outra fila muda configuração, testes de recuperação e operação do worker. |
| OQ-3 · TD-03 | Começar com MP4/H.264, AAC opcional, remux para reprodução e três tentativas totais para falhas transitórias. | Aceitar outros formatos pode exigir transcodificação e outro orçamento de CPU/disco. |
| OQ-4 · TD-04 | URL curta estável. Somente o dono lê um rascunho processado. | Liberar o link já nesta fase exige definir o compartilhamento e testar leitura anônima. |
| OQ-5 · TD-05 | Streaming autorizado com um Range e download do original, ambos por fluxo na API. | Redirecionar ao storage altera autorização durante a validade da URL e os testes de headers. |

**Resultado.** Em 01/12/2026, o responsável aprovou a opção A nas cinco decisões. As questões OQ-1 a OQ-5 estão resolvidas. A validação abrange os requisitos, contratos e testes previstos. A execução será registrada no [progresso da fase](progress.md).

## Revisão da implementação

As cinco decisões permanecem válidas. Os sete SIs foram concluídos e o aceite confronta funcionalidades, contratos, autorização, erros, eventos, dependências e testes com o enunciado. A fundação equivalente para Codex e as instruções locais foram consolidadas. Evidências: [progress.md](progress.md) e [acceptance.md](acceptance.md). Sem questão bloqueante de implementação identificada.
