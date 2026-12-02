# Instruções para Codex

Leia e aplique o CLAUDE.md deste diretório, que concentra as convenções existentes. As instruções abaixo adaptam o workflow à ferramenta.


## Fase 03 — Vídeos

O módulo de vídeos está em nestjs-project/src/videos (src/videos no backend). Uploads cuidam de rascunho, multipart e outbox. Reading expõe GET /videos/:id e /thumbnail, /stream e /download. Worker valida MP4/H.264 com AAC opcional, gera JPEG e MP4 faststart. JWT identifica o dono pelo canal, inclusive após READY. MinIO privado, Redis/BullMQ e worker FFmpeg rodam no Compose.

As migrations são explícitas e reversíveis. Eventos usam IDs estáveis e contador de tentativas persistido. Download preserva o original. Streaming usa pipeline com backpressure e cancelamento. Consulte os contratos, testes e resultados em docs/phases/phase-03-videos e nestjs-project/README.md (caminhos desde a raiz).

Para testes de vídeo, execute npm test e npm run test:e2e na imagem video-worker, que tem FFmpeg/ffprobe. Use banco de teste exclusivo e --runInBand. Definition of Done exige tsc, lint, testes completos e OpenAPI atualizado. Não versionar .env, mídia de teste, tokens ou logs locais.

Use a skill streamtube-workflow em .agents/skills na raiz. Ela mapeia as etapas do pipeline, as regras e os leitores. As instruções e decisões do usuário nesta sessão prevalecem. Execute os passos autorizados em sequência, testando cada um antes de avançar.
