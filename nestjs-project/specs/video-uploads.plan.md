---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.3
target_file: test/video-uploads.e2e-spec.ts
---

# Upload multipart — plano de testes HTTP

Usar PostgreSQL de teste, usuários com canal, guard JWT e MinIO privado. O cliente envia bytes ao MinIO e conserva o identificador público e a chave de idempotência.

| Rota | Ação do cliente | Evidência esperada |
|---|---|---|
| POST /videos/uploads | Criar um upload e repetir com a mesma chave. Mudar o título na repetição. | 201 e Location, depois 200 com o mesmo ID. Dados diferentes dão 409. |
| POST /videos/:id/upload/parts | Pedir URLs como dono, outro usuário e anônimo. | 200 para o dono, 404 para outro canal e 401 sem token. |
| GET /videos/:id/upload/parts | Consultar uma sessão nova e retomar após perder conexão. | A sessão começa vazia. Após interrupção, os números, tamanhos e ETags confirmados permitem selecionar somente a parte ausente. A integração com MinIO exercita o envio dos bytes. |
