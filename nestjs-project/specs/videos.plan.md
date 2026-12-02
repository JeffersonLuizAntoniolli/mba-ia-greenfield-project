---
subproject: backend
runner: jest+supertest+postgres+minio+redis+ffmpeg
scope: phase-03-videos
si: SI-03.6
target_file: test/videos.e2e-spec.ts
---
# Consulta e leitura de vídeos
1. Criar rascunho e conferir status sem links. Enviar MP4 por URL assinada. Outbox e worker reais levam a READY.
2. Download com SHA-256 original, JPEG legível e intervalos inicial/sufixo/aberto idênticos ao storage. 416 com Content-Range e múltiplos intervalos com 200.
3. Decodificar primeiro frame apenas com os bytes iniciais do faststart.
4. Anônimo 401, outro canal e ID inválido 404, rascunho 409.
5. Mídia inválida ERROR/INVALID_MEDIA sem links. 413/415/410 cobertos na suíte de upload.
