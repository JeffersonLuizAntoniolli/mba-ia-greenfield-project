---
scope_type: phase
related_phases: [3]
status: decided
date: 2026-12-01
scope_description: "Backend de upload, processamento, reprodução e download de vídeos."
---

# Fase 03 — Decisões técnicas de vídeos

**Estado da revisão.** O enunciado define MinIO local, processamento em segundo plano e capacidade de 10 GB. As cinco decisões foram aprovadas em 01/12/2026. O JWT, o vínculo usuário–canal, as migrations TypeORM e o formato de erro de domínio vêm das fases anteriores. [Enunciado da Full Cycle](https://plataforma.fullcycle.com.br/courses/a091b0fe-a5c6-4287-a3d3-1ec61defcfd3/420/224/266/conteudos?projeto=70&fase=296) · [Plano geral](../project-plan.md) · [Referências técnicas](../phases/phase-03-videos/library-refs.md)

## TD-01: Armazenamento e retomada do upload

**Scope:** Backend

**Capability:** Transversal — covers: Serviço de armazenamento de arquivos (vídeos e thumbnails); Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance; Pré-cadastro automático do vídeo como rascunho ao iniciar o upload

**Fixado pelo enunciado:** MinIO em Docker, compatível com S3. **Opção A aprovada:** bucket privado e upload multipart direto, assinado pelo backend usando o AWS SDK v3. O servidor cria o rascunho antes de emitir a primeira URL, deriva a chave do ID do vídeo e reserva uma sessão por rascunho. Em cada parte, o cliente guarda o ETag. Ao reconectar, consulta as partes no MinIO por meio da API e envia só as ausentes. URLs expiram em 15 min e podem ser reemitidas para o dono. A sessão dura 24 h.

Adotar 10 GB decimais (10.000.000.000 bytes), partes de 16 MiB exceto a última. Conferir tamanho declarado, número, tamanho real e ordem das partes no storage antes de concluir, incluindo a paginação de ListParts. Confirmar o tamanho do objeto final antes de liberar o processamento. Abortar multipart vencido e remover objeto órfão inválido. Um proxy no Nest com backpressure seria mais simples para o cliente, mas ocuparia conexões e banda da API durante toda a transferência. Um único PUT obrigaria a reenviar tudo após uma interrupção.

**Recommendation:** Option A — Multipart direto e retomável no MinIO.

**Decision:** A — Multipart direto e retomável no MinIO.

---

## TD-02: Fila e entrega do trabalho

**Scope:** Backend

**Capability:** Serviço de processamento em segundo plano (filas)

**Opção A aprovada:** BullMQ 5 com Redis persistente e consumidor Nest independente. A integração Nest fornece produtor e consumidor. Redis acrescenta um serviço ao Compose. RabbitMQ com confirmações também serviria, mas exige configurar retentativas e redespacho. Uma fila em memória perderia trabalho ao reiniciar.

Registrar em uma transação PostgreSQL a passagem para PROCESSING e uma linha de outbox única por vídeo. Um despachante envia o evento e só então marca o envio. Identificador estável do job e transição condicional no banco permitem repetir uma entrega após queda. Usar persistência Redis e política de memória noeviction. Reconciliar eventos pendentes e vídeos em processamento sem job ativo após indisponibilidade.

**Recommendation:** Option A — BullMQ 5, Redis e outbox PostgreSQL.

**Decision:** A — BullMQ 5, Redis e outbox PostgreSQL.

---

## TD-03: Validação da mídia e worker

**Scope:** Backend

**Capability:** Transversal — covers: Processamento automático do vídeo após upload (extração de duração e metadados); Geração automática de thumbnail a partir de um frame do vídeo

**Opção A aprovada:** aceitar MP4 com vídeo H.264 e áudio AAC opcional. Validar trilhas reais com ffprobe, extrair duração, largura, altura, contêiner e codecs. FFmpeg gera JPEG de um frame válido e prepara uma cópia de reprodução MP4 com o índice no início (faststart) por remux quando necessário. O download preserva o original. Mais formatos e transcodificação ampliariam a compatibilidade ao custo de CPU, armazenamento e tempo de processamento.

Um job por worker inicialmente. Copiar o original em fluxo para diretório temporário exclusivo, limitar tempo, espaço e paralelismo, e liberar temporários ao concluir ou falhar. Escrever os artefatos em chaves por tentativa. Somente o worker com a tentativa vigente pode promover as chaves e marcar READY. Arquivo inválido falha de imediato. Falhas transitórias admitem até três tentativas totais com espera exponencial. Após esgotamento, persistir ERROR com motivo estável e conservar a trilha do job.

**Recommendation:** Option A — Worker FFmpeg/ffprobe para MP4 H.264.

**Decision:** A — Worker FFmpeg/ffprobe para MP4 H.264.

---

## TD-04: Identidade e autorização

**Scope:** Backend

**Capability:** URL única por vídeo, sem conflito com outros vídeos

**Opção A aprovada:** derivar uma URL estável do UUID aleatório do vídeo codificado em base64url (22 caracteres). A PK garante unicidade. Numa colisão de PK na criação, gerar outro UUID. Títulos iguais são legítimos. Um slug por título exigiria resolver colisões e manter redirecionamentos em renomeações.

O usuário autenticado controla o upload e o processamento dos vídeos do próprio canal. Enquanto forem rascunhos, restringir o acesso de leitura somente ao proprietário, mesmo após READY. A Fase 04 trata publicação e visibilidade, e a Fase 05 trata acesso anônimo. Uma URL assinada compartilhável anteciparia uma decisão de produto sobre rascunhos. Separar disponibilidade técnica de publicação.

**Recommendation:** Option A — URL curta estável e leitura limitada ao dono.

**Decision:** A — URL curta estável e leitura limitada ao dono.

---

## TD-05: Streaming e download

**Scope:** Backend

**Capability:** Transversal — covers: Reprodução via streaming (sem necessidade de download completo); Download do vídeo pelo usuário

**Opção A aprovada:** a rota estável autentica o dono e retransmite o corpo de GetObject em fluxo, com backpressure e cancelamento se o cliente desconectar. A reprodução admite um intervalo HTTP de bytes. O download define Content-Disposition attachment e transmite o original. Um redirecionamento para uma URL pré-assinada reduziria o tráfego de saída da API, mas o link continuaria válido até expirar. HLS exigiria empacotar segmentos e manter manifestos. O custo da escolha é medir conexões e memória no streaming de saída.

**Recommendation:** Option A — Range pela API e download do original.

**Decision:** A — Range pela API e download do original.

---

## Decisions Summary

| ID | Scope | Decision | Recommendation | Choice |
|---|---|---|---|---|
| TD-01 | Backend | Armazenamento e retomada do upload | A — Multipart direto e retomável no MinIO | A |
| TD-02 | Backend | Fila e entrega do trabalho | A — BullMQ 5, Redis e outbox PostgreSQL | A |
| TD-03 | Backend | Validação da mídia e worker | A — Worker FFmpeg/ffprobe para MP4 H.264 | A |
| TD-04 | Backend | Identidade e autorização | A — URL curta estável e leitura limitada ao dono | A |
| TD-05 | Backend | Streaming e download | A — Range pela API e download do original | A |
