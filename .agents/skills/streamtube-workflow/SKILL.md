---
name: streamtube-workflow
description: Planejar, implementar e revisar fases do StreamTube seguindo os artefatos e contratos do curso. Use neste repositório para evolução do backend e da infraestrutura.
---
# Workflow do StreamTube no Codex

A raiz do repositório contém os arquivos referenciados abaixo. Leia AGENTS.md e CLAUDE.md da raiz e do subprojeto antes de editar. Não recomece uma fase com progress.md existente.

1. Research. Leia .claude/skills/research/SKILL.md e registre alternativas, trade-offs e decisão em docs/decisions. Consulte documentação via Context7 antes de implementar APIs de bibliotecas.
2. Contexto. Leia .claude/skills/plan-context/SKILL.md e consolide plano do projeto, decisões e inventário em context.md.
3. Validação. Leia .claude/skills/plan-validate/SKILL.md e registre gaps em validation.md.
4. Resolução. Leia .claude/skills/plan-resolve/SKILL.md. Resolva gaps com evidências ou decisão do usuário, fixe bibliotecas em library-refs.md e valide até clean.
5. Plano. Leia .claude/skills/plan-build/SKILL.md. Gere SIs com testes, contratos, autorização, erros, eventos, dependências e entregáveis.
6. Test specs. Quando útil, use .claude/skills/plan-test-specs/SKILL.md e grave os cenários em nestjs-project/specs.
7. Implementação. Leia .claude/skills/implement/SKILL.md e .claude/skills/testing-guide-nestjs-project/SKILL.md. Implemente os SIs autorizados, execute testes e atualize progress.md. Respeite a autorização de execução contínua quando fornecida.

## Adaptação dos mecanismos

Read/Grep/Edit/Bash das skills originais significam leitura, rg, edição por patch e execução de comandos disponíveis no Codex. Não invente ferramentas com os nomes do Claude. Os leitores de .claude/agents (plan-reader, phases-reader, inventory-digest-reader, decisions-reader, decisions-detail-reader e decisions-correlator) podem ser executados manualmente no mesmo agente, lendo suas instruções e produzindo as mesmas evidências. Delegação só quando explicitamente solicitada ou necessária pelas instruções aplicáveis.

As regras .claude/rules/typescript-strict.md, typeorm-queries.md, typeorm-migrations.md, nestjs-*.md e auth-jwt.md se aplicam aos arquivos correspondentes. Leia a regra relevante antes de mudar a camada. O frontend permanece fora do escopo da Fase 03.

A configuração MCP portátil está em .codex/config.toml. Inicie o Codex na raiz do checkout confiável. Se MCP não estiver disponível na sessão, informe a limitação e execute a mesma consulta verificável pelo cliente de protocolo ou CLI local, registrando a evidência. Não declare uma conexão de ferramenta que não ocorreu.

Publicar ou entregar exige autorização do usuário. Preserve histórico Git Flow e nunca crie commit de desenvolvimento diretamente na main. Inspecione arquivos e segredos antes de publicar.
