---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.4
target_file: test/video-uploads.e2e-spec.ts
---

# Conclusão do upload

Enviar uma lista ordenada de números de parte e ETags ao endpoint autenticado de conclusão. O dono recebe 202 com o mesmo ID e link de status ao repetir uma conclusão aceita. Outro canal recebe 404, uma parte divergente recebe 409 e uma sessão vencida recebe 410. A integração usa PostgreSQL, MinIO e Redis reais para verificar objeto, estado, unicidade da outbox, recuperação após interrupção e deduplicação da publicação.
