---
subproject: backend
runner: jest+postgres+minio+redis+ffmpeg
scope: phase-03-videos
si: SI-03.5
target_file: src/videos/worker/video-worker.integration-spec.ts
---

# Processamento assíncrono

- Processar MP4 H.264 conhecido de 2 s, 160 × 120, com e sem AAC. Conferir duração com tolerância de 40 ms, codecs, tamanho original, JPEG decodificável e índice moov antes de mdat na cópia de reprodução. Original permanece íntegro.
- Rejeitar arquivo ilegível, áudio sem vídeo, codec não aceito e mídia truncada. ERROR/INVALID_MEDIA na primeira tentativa.
- Injetar falha temporária na fronteira do storage. O BullMQ real deve aplicar retentativa e concluir, sem artefatos da tentativa anterior.
- Manter indisponibilidade na fronteira do storage. A terceira tentativa termina em ERROR e preserva o job falho.
- Reentregar após READY e simular sobreposição de tentativas. Apenas a tentativa vigente pode promover saídas ou estado.
- Repor job perdido sem reiniciar o limite persistido de três tentativas. Reconciliar falha final sem confirmação no banco.
- Recolher objetos, multipart e diretórios órfãos sem remover arquivos referenciados ou trabalho vigente.
- Todos os casos usam banco e fila exclusivos. Remover objetos e recursos de teste ao final.
