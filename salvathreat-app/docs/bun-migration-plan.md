# Plano de migração do backend para Bun + TypeScript

Data: 2026-09-10
Escopo: reescrever `backend/` (Python 3.11 / FastAPI) como `backend-bun/` (Bun 1.3 / TypeScript), módulo a módulo, mantendo o **mesmo banco de dados, o mesmo contrato HTTP e o mesmo frontend**. O backend Python continua funcionando até a paridade completa ser provada por testes automatizados.

Duas decisões de stack vêm de fora deste repositório e são tratadas como fechadas: **Prisma** como ORM, e o **SDK Pi** (`@earendil-works/pi-coding-agent`) para o agente de IA, reaproveitando o padrão já em produção em `/home/home/Documentos/repositorios/Harness` (projeto irmão, sem relação de código com o SalvaThreat, mas cuja integração com o Pi foi inspecionada diretamente para embasar a Fase 8 — ver `Harness/backend/src/lib/chat/sessao.ts`, `credencial.ts` e `lib/pi/cwd.ts`).

---

## 1. Inventário do que será migrado

Levantado do código em `backend/app` no commit `72a92e9`.

| Item | Quantidade |
|---|---|
| Linhas de Python (app) | 18.111 |
| Routers | 33 arquivos, 175 endpoints REST + 1 WebSocket |
| Modelos SQLAlchemy | 34 tabelas |
| Migrações Alembic | 36 (head: `v7w8x9y0z1a2`) |
| Schemas Pydantic | 1.218 linhas |
| Serviços | 1.918 linhas |
| Agente de IA (pydantic-ai) | 1.238 linhas, 16 tools |
| Servidor MCP + OAuth 2.1 | 1.061 linhas |
| Seed da base de conhecimento | 2.078 linhas de dados |
| Testes pytest | 15 arquivos, 3.214 linhas, contra Postgres real |

### Endpoints por router

| Router | Prefixo | Endpoints | LOC | Dependências especiais |
|---|---|---|---|---|
| auth | /api/auth | 8 | 274 | JWT HS256, bcrypt, OIDC (Authlib), LDAP, sessão assinada |
| users | /api/users | 7 | 265 | |
| products | /api/products | 5 | 176 | |
| collaborators | /api/products | 5 | 400 | |
| invitations | /api/invitations | 6 | 363 | SMTP + templates Jinja |
| frameworks | /api/frameworks | 5 | 174 | |
| threats | /api/threats | 6 | 229 | |
| mitigations | /api/mitigations | 6 | 227 | |
| models | /api/models | 6 | 212 | |
| diagrams | /api/diagrams | 5 | 235 | |
| diagram_versions | /api/diagram-versions | 6 | 186 | version_service (diff/restore) |
| diagram_threats | /api/diagram-threats | 5 | 452 | risk_service |
| diagram_mitigations | /api/diagram-mitigations | 5 | 256 | risk_service |
| component_templates | /api/component-templates | 13 | 713 | |
| attack | /api/attack | 5 | 152 | dataset ATT&CK em `app/data` |
| search | /api/search | 1 | 175 | |
| analytics | /api/analytics | 1 | 247 | |
| approvals | /api/approvals | 2 | 111 | |
| notifications | /api/notifications | 5 | 117 | |
| audit | /api/audit | 2 | 141 | |
| product_downloads | /api/products | 7 | 729 | JSON, CSV, HTML, Markdown, DOCX (python-docx), ZIP, SVG |
| integrations | /api/integrations | 6 | 300 | Jira REST (httpx) |
| api_tokens | /api/api-tokens | 3 | 116 | |
| oidc_providers | /api/sso/providers | 4 | 99 | |
| ldap_providers | /api/ldap/providers | 5 | 116 | ldap3 |
| groups | /api/groups | 8 | 159 | |
| scim_tokens | /api/scim-tokens | 3 | 59 | |
| scim | /scim/v2 | 15 | 483 | RFC 7644, autenticação bearer própria |
| ai_config | /api/ai-config | 6 | 239 | Fernet, teste de provedor |
| ai_conversations | /api/ai-conversations | 11 | 370 | SSE streaming, pydantic-ai |
| mcp_oauth_ui | / | 3 | 372 | páginas HTML de consentimento |
| collaboration | /ws/diagrams/{id} | 1 WS | 300 | presença em tempo real |
| MCP (mount ASGI) | /mcp/ | – | 1061 | SDK `mcp`, Streamable HTTP, OAuth 2.1 |

### Infra transversal

- `main.py`: CORS, SessionMiddleware (cookie assinado com itsdangerous), lifespan que roda `seed_knowledge_base()` e inicia o session manager do MCP.
- `config.py`: 20 settings via pydantic-settings (env vars). Devem ser lidas com **os mesmos nomes**.
- Redis: cache (`redis_cache.py`), rate limit (`slowapi`), usado também pelo agente de IA. Falha de Redis é tolerada.
- `entrypoint.sh`: `alembic upgrade head` e depois uvicorn na porta 8000.
- Testes: pytest + TestClient contra `salvathreat_test` no Postgres.

---

## 2. Decisões de stack

Escolhas fechadas para não reabrir discussão a cada fase. Cada uma tem o motivo e a alternativa descartada.

| Área | Escolha | Motivo | Descartado |
|---|---|---|---|
| Runtime | **Bun 1.3.x** | pedido do projeto; servidor HTTP, WebSocket, `Bun.password` (bcrypt) e test runner nativos | Node |
| Framework HTTP | **Hono** + `@hono/zod-openapi` | roteamento por módulo como o APIRouter, middlewares, OpenAPI gerado a partir dos schemas Zod (mantém `/openapi.json` e `/docs`), WebSocket via `hono/bun` | Elysia (acoplado ao Bun, ecossistema menor), Express (sem tipagem, sem OpenAPI nativo) |
| Validação | **Zod** | mapeia 1:1 com Pydantic; gera OpenAPI | class-validator |
| ORM | **Prisma** (Client + Migrate) | `prisma db pull` introspecciona o banco legado direto do Postgres; schema único e tipado ponta a ponta; `prisma migrate diff`/`resolve` faz o baseline sem reescrever histórico | Drizzle (schema tem que ser mantido à mão em paralelo ao Alembic durante o cutover) |
| Migrações | Alembic **congelado** no head `v7w8x9y0z1a2`; baseline do Prisma Migrate a partir daí, novas migrações só via `prisma migrate dev`/`deploy` | evita reescrever 36 migrações; `alembic_version` fica como marcador de rollback, `_prisma_migrations` passa a ser a fonte de verdade dali em diante | reescrever histórico |
| JWT | **jose** | HS256 com o mesmo `SECRET_KEY`: tokens emitidos pelo Python continuam válidos durante o cutover | jsonwebtoken |
| Senhas | **Bun.password** (bcrypt) | verifica hashes `$2b$` gerados pelo passlib sem rehash | bcryptjs |
| Chaves de IA cifradas | **Fernet reimplementado** em TS (AES-128-CBC + HMAC-SHA256, PBKDF2 idêntico a `ai/encryption.py`) | ler as chaves já gravadas sem exigir recadastro | trocar o algoritmo e migrar dados |
| Sessão OIDC | cookie assinado com `hono/cookie` (`signedCookie`) | só guarda `state`/`nonce` do fluxo de login; não precisa ser compatível com itsdangerous | portar itsdangerous |
| OIDC/SSO | **openid-client** v6 | discovery, PKCE, userinfo | Authlib não tem porte |
| LDAP | **ldapts** | bind, StartTLS/LDAPS, busca paginada, ativamente mantido | ldapjs (abandonado) |
| SCIM | código próprio (já é assim no Python) | | |
| E-mail | **nodemailer** + templates **Eta** | Eta usa sintaxe próxima ao Jinja; os 4 templates HTML são convertidos | Handlebars |
| Rate limit | **hono-rate-limiter** com store Redis | substitui slowapi | |
| Redis | **ioredis** | maturidade, reconexão, cluster | `Bun.redis` (ainda experimental) |
| HTTP client | `fetch` nativo + `undici` para CA bundle customizado | substitui httpx | axios |
| Agente de IA | **Pi** (`@earendil-works/pi-coding-agent`), reaproveitando o padrão já em produção em `Harness/backend/src/lib/chat/sessao.ts` e `credencial.ts` | já resolvido no Harness: `ModelRuntime` multi-provedor (nuvem + OpenAI-compatible custom), `defineTool` com JSON Schema, `session.subscribe` em streaming, acumulador de `text_delta` por linha, credencial só em memória via `setRuntimeApiKey` — mesmo modelo de segurança que o SalvaThreat já quer (chave nunca em log/disco) | Vercel AI SDK e SDKs crus dos provedores (reimplementariam do zero o que o Harness já tem testado) |
| MCP | **@modelcontextprotocol/sdk** (Streamable HTTP) | SDK de referência; inclui helpers de OAuth server | |
| DOCX | **docx** (npm) | gera OOXML puro em TS | |
| ZIP | **fflate** | sem dependência nativa | archiver |
| CSV | **csv-stringify** | | |
| Logs | **pino** | JSON estruturado, rápido | |
| Testes | **bun test** + Postgres `salvathreat_test` + **suíte de paridade** (seção 5) | | vitest |
| Lint/format | **Biome** | um binário para lint e format | eslint+prettier |

---

## 3. Layout do novo backend

Espelha a estrutura Python **arquivo por arquivo** para facilitar a revisão "linha por linha". Nome do arquivo TS = nome do arquivo Python. Nome das funções e a ordem dos endpoints são preservados. Docstrings viram comentários JSDoc.

```
salvathreat-app/
├── backend/                  # Python (mantido até o cutover final)
└── backend-bun/
    ├── package.json
    ├── bunfig.toml
    ├── tsconfig.json
    ├── biome.json
    ├── prisma/
    │   ├── schema.prisma     # introspeccionado do banco legado, revisado à mão contra app/models/*.py
    │   └── migrations/       # baseline pós-Alembic + migrações novas via prisma migrate
    ├── Dockerfile
    ├── entrypoint.sh         # prisma migrate deploy && bun run src/main.ts
    ├── src/
    │   ├── main.ts           # = app/main.py  (app Hono, middlewares, mount dos routers, lifespan)
    │   ├── config.ts         # = app/config.py (zod-env, mesmos nomes de variáveis)
    │   ├── database.ts       # = app/database.py (PrismaClient singleton)
    │   ├── schemas/          # = app/schemas/*.py (Zod; tipos de modelo vêm do Prisma Client)
    │   ├── auth/             # = app/auth/*  (jwt, password, permissions, dependencies, rate_limit, scim_auth, secrets)
    │   ├── services/         # = app/services/*
    │   ├── utils/            # = app/utils/diagram_svg.py
    │   ├── ai/               # = app/ai/*  (agent.ts com Pi SDK, encryption)
    │   ├── mcp/              # = app/mcp/* (server, tools, oauth_provider, context)
    │   ├── routers/          # = app/routers/*.py
    │   ├── templates/        # e-mails (Eta) e páginas OAuth
    │   ├── data/             # attack_techniques.json
    │   ├── seed/             # seed.py + seed_data.py convertidos em JSON + loader
    │   └── scripts/          # seed_knowledge_base.ts
    └── tests/
        ├── unit/             # = backend/tests/test_*.py portados
        └── parity/           # suíte de paridade Python x Bun (seção 5)
```

Durante a migração o `docker-compose.yml` ganha um serviço `backend-bun` na porta `8002`, apontando para o **mesmo Postgres e Redis**. O frontend escolhe o backend via `VITE_API_URL`.

---

## 4. Regras da migração "linha por linha"

1. **Um PR por módulo.** Cada PR porta um router (ou serviço) completo, seus schemas, seus testes pytest equivalentes e adiciona o módulo à suíte de paridade. PR só é mesclado com paridade verde.
2. **Ordem dos endpoints e nomes de função preservados.** `def list_products` vira `listProducts`, no mesmo arquivo, na mesma posição. Facilita `diff` lado a lado na revisão.
3. **Comentários e docstrings são portados**, não descartados. Eles carregam regras de negócio (ex.: "backend handles Redis unavailability gracefully").
4. **Mesmo status HTTP, mesmo corpo de erro.** FastAPI responde `{"detail": "..."}` e `422` com lista de erros. Um middleware de erro no Hono reproduz **exatamente** esse formato, incluindo o shape de erro de validação do Pydantic (`loc`, `msg`, `type`). O frontend depende disso.
5. **Mesma serialização.** Datas em ISO 8601 com timezone, `null` em vez de campo ausente, nomes em `snake_case`. Zod schemas de resposta garantem isso.
6. **Nada de "melhorias" durante o porte.** Bug encontrado no Python é registrado em `docs/bun-migration-findings.md` e corrigido nos dois lados em PR separado. Isso mantém a paridade verificável.
7. **Permissões idênticas.** `auth/permissions.py` (164 linhas) é portado primeiro e coberto por testes de tabela verdade antes de qualquer router usá-lo.
8. **Cada fase termina com checklist assinado** (seção 6) e a suíte de paridade completa passando para todos os módulos já migrados.

---

## 5. Estratégia de verificação

### 5.1 Testes unitários portados

Os 15 arquivos de `backend/tests` são portados para `bun test`, um a um, na fase do módulo correspondente. Mesmos cenários, mesmos asserts.

### 5.2 Suíte de paridade (a garantia real)

Um harness em `tests/parity/` que:

1. Sobe o Postgres de teste e aplica o seed.
2. Sobe **os dois backends** (Python em `:8001`, Bun em `:8002`) contra o mesmo banco, com o mesmo `SECRET_KEY`.
3. Para cada caso (arquivo YAML com método, path, headers, body, usuário), envia a mesma requisição aos dois e compara status, headers relevantes e corpo JSON normalizado (ordem de chaves, timestamps com tolerância, IDs autoincrement mapeados).
4. Para mutações, restaura o banco (transação ou `TRUNCATE ... RESTART IDENTITY`) entre execuções para que ambos partam do mesmo estado.
5. Gera um relatório por endpoint: `IGUAL`, `DIFERENTE (diff)`, `NÃO COBERTO`.

Meta: **175/175 endpoints cobertos** antes do cutover. A cobertura é gerada automaticamente a partir do `/openapi.json` do Python, então nenhum endpoint fica de fora por esquecimento.

Casos especiais fora do harness genérico:

- **SSE do chat de IA**: comparado com provedor mockado (servidor HTTP local que responde como OpenAI), verificando a sequência de eventos `delta`/`done`/`error` e as propostas geradas.
- **WebSocket de presença**: teste de integração com dois clientes conectados a cada backend, verificando as mesmas mensagens de join/leave/cursor.
- **DOCX/ZIP**: comparados após descompactação (XML normalizado), não byte a byte.
- **MCP**: usa o cliente oficial `@modelcontextprotocol/sdk` para listar tools, chamar cada uma e comparar respostas; fluxo OAuth completo (register, authorize, token, refresh, revoke).
- **OIDC/LDAP/SCIM**: já existem `docker-compose.dev.yml` (Keycloak) e `docker-compose.ldap-test.yml`. Os mesmos cenários são executados contra os dois backends.

### 5.3 Testes de carga (só antes do cutover)

`k6` nos 10 endpoints mais usados pelo frontend (login, list products, get diagram, save diagram, list threats) para confirmar que o Bun não regride latência p95 nem uso de memória em relação ao Python.

---

## 6. Fases e ordem de execução

A ordem segue as dependências entre módulos. Cada fase lista entregáveis e critério de saída. Estimativas assumem uma pessoa em tempo integral que conhece ambas as stacks.

### Fase 0: Fundação (1 semana)

Entregáveis:
- `backend-bun/` scaffold: Hono, Zod, Prisma, Biome, `bun test`, Dockerfile multi-stage, `entrypoint.sh`.
- `config.ts` lendo as 20 variáveis com os mesmos nomes e defaults de `config.py`.
- `prisma/schema.prisma` gerado por `prisma db pull` do banco atual (na porta 5455 deste ambiente) e depois **revisado à mão** contra `app/models/*.py` (tipos, nullability, defaults, índices, `onDelete`, nomes de tabela/coluna via `@@map`/`@map` para preservar `snake_case`). `prisma migrate resolve --applied <baseline>` marca esse estado como já aplicado, sem tocar no `alembic_version` existente.
- Middleware de erro que reproduz o formato do FastAPI (`detail`, `422` com `loc/msg/type`).
- Middleware CORS com os mesmos origins; middleware de request-id e logging.
- `GET /health` e `GET /openapi.json`.
- `docker-compose.yml` com serviço `backend-bun` em `:8002`.
- Harness de paridade rodando contra `/health`.
- Findings doc criado.

Critério de saída: `docker compose up` sobe os dois backends no mesmo banco; paridade verde em `/health`; CI executa `bun test` e a paridade.

### Fase 1: Autenticação e usuários (1,5 semanas)

Porta `auth/*` (jwt, password, permissions, dependencies, rate_limit, secrets), `routers/auth.py` (só login local e registro por convite; OIDC/LDAP ficam para a Fase 7), `routers/users.py`, `routers/api_tokens.py`, `services/audit.py`.

Pontos de atenção:
- Token JWT tem que validar nos dois backends (mesmo `SECRET_KEY`, `algorithm`, `access_token_expire_minutes`).
- `Bun.password.verify` contra hashes existentes do passlib.
- Tabela verdade de `permissions.py` (admin / standard / viewer × owner / collaborator / público) reproduzida em teste.
- Rate limit com Redis e comportamento sem Redis.

Testes: `test_auth.py`, `test_permissions.py`, `test_api_tokens.py`.

### Fase 2: Produtos e colaboração básica (1 semana)

`products`, `collaborators`, `invitations` (+ `email_service` com nodemailer e os 4 templates convertidos), `groups`, `notifications` (+ `notification_service`), `approvals`, `audit` router.

Testes: `test_products.py`, `test_diagram_edit_permissions.py` (parte), e-mail com servidor SMTP fake (já existe `gitea-dev-mail`/Mailhog no ambiente; usar `smtp4dev` no compose de teste).

### Fase 3: Base de conhecimento (1 semana)

`frameworks`, `threats`, `mitigations`, `models`, `attack` (+ `data/attack_techniques`), `component_templates` (13 endpoints, o maior router), seed (`seed.py` e `seed_data.py` convertidos para JSON + loader idempotente que roda no startup como o lifespan Python).

Ponto de atenção: o seed é idempotente por nome; o loader TS precisa produzir **exatamente as mesmas linhas** ou a paridade das listagens quebra. Verificar com `pg_dump --data-only` das tabelas de KB após seed por cada backend.

Testes: `test_attack.py`, `test_component_apply.py`.

### Fase 4: Diagramas, ameaças e risco (1,5 semanas)

`diagrams`, `diagram_versions` (+ `version_service`: create/restore/compare, 435 linhas com lógica de diff), `diagram_threats`, `diagram_mitigations`, `risk_service` (cálculo de score, severidade, risco residual), `search`, `analytics`.

Ponto de atenção: `risk_service` é matemática pura; portar com testes de tabela (`test_risk_service.py`) antes dos routers. `version_service.compare_versions` tem regras de rotulagem que precisam de fixtures reais exportadas do Python.

Testes: `test_risk_service.py`, `test_analytics.py`, `test_diagram_edit_permissions.py` (restante).

### Fase 5: Exportações e relatórios (1 semana)

`product_downloads` (JSON, CSV, HTML, Markdown, DOCX, ZIP, security-status) e `utils/diagram_svg.py`.

Ponto de atenção: o HTML/Markdown do relatório é gerado por string em Python; portar como template literal mantendo a ordem das seções. DOCX via lib `docx` comparado por XML normalizado.

Testes: `test_product_downloads.py`.

### Fase 6: Integrações externas (0,5 semana)

`integrations` (Jira: config cifrada, test, projects, create issue) com `fetch`. Testado contra um mock de Jira (servidor HTTP local com as 3 rotas usadas).

### Fase 7: SSO corporativo (1,5 semanas)

`oidc_providers` + fluxo OIDC em `auth` (openid-client, cookie assinado para state/nonce), `ldap_providers` + `services/ldap_auth.py` (ldapts), `scim_tokens`, `scim` (15 endpoints RFC 7644), `auth/scim_auth.py`, segredos cifrados com Fernet TS.

Ponto de atenção: aqui está o maior risco de regressão silenciosa. Rodar os cenários de `docs/scim-keycloak.md` e `docs/ldap.md` com os composes de dev contra os dois backends. Testar LDAP com StartTLS, LDAPS e `verify_cert=false`.

Testes: `test_ldap_auth.py`.

### Fase 8: IA com o SDK Pi (2 semanas)

Em vez de integrar os SDKs crus de OpenAI/Anthropic, o agente é remontado sobre **`@earendil-works/pi-coding-agent`** ("Pi"), reaproveitando literalmente o padrão que já roda em produção em `/home/home/Documentos/repositorios/Harness/backend/src/lib/chat/` (`sessao.ts`, `credencial.ts`, `ferramentas.ts`) e `src/lib/pi/` (`cwd.ts`, `historico.ts`). O Harness já resolveu, com testes, exatamente os problemas que `ai_service.py`/`ai/agent.py` resolvem hoje em Python: sessão de agente com tool-calling, streaming por linha, credencial que nunca toca disco, múltiplos provedores incluindo endpoints OpenAI-compatible custom. Portar é adaptar esse padrão ao domínio do SalvaThreat, não inventar um novo.

**Peças portadas:**

- `ai/encryption.ts`: Fernet compatível com `ai/encryption.py` (PBKDF2) e outro para `auth/secrets.py` (SHA-256), testado decifrando valores gerados pelo Python.
- `ai/runtime.ts` (novo, equivalente ao par `credencial.ts` + trecho de `ModelRuntime` do Harness): traduz o `AIConfig` do SalvaThreat (`provider`, `model_name`, `api_key_encrypted`, `base_url`) para o `ModelRuntime` do Pi.
  - `provider = "openai"` ou `"anthropic"` → catálogo embutido do SDK, só `runtime.setRuntimeApiKey(provider, chave)`.
  - `provider = "openai_compatible"` (Azure, LiteLLM, gateway interno) → `runtime.registerProvider(id, { api: "openai-completions", baseUrl: config.base_url, models: [...] })`, exatamente a família que o Harness já usa para `lmstudio`/`local`/`openrouter`. É o caso de uso mais parecido: base URL configurável, catálogo tratado como custom.
  - A chave é descriptografada só no momento do request e passada via `setRuntimeApiKey` **em memória** — nunca grava `auth.json` em disco, seguindo a mesma razão documentada em `credencial.ts` (a chave não pode ter ciclo de vida fora do processo).
- `ai/agent.ts` (equivalente a `agente-de-run.ts`/`sessao.ts` do Harness): monta a sessão com `createAgentSession({ cwd: CWD_NEUTRO, sessionManager: SessionManager.inMemory(), modelRuntime, model, noTools: "builtin", customTools, systemPrompt: SYSTEM_PROMPT })`.
  - `noTools: "builtin"` desliga `bash`/`edit`/`write` nativos do Pi — o SalvaThreat não deve tocar sistema de arquivos, só o banco via as 16 tools.
  - `CWD_NEUTRO_DO_PI`: **replicar o achado do Harness em `lib/pi/cwd.ts`** — o SDK sempre injeta `"Current working directory: <cwd>"` no system prompt, mesmo com `noExtensions`/`noSkills`/`noPromptTemplates`/`noThemes`/`noContextFiles` ligados (essas flags só desligam descoberta de recursos, não essa linha). Usar um diretório neutro fora de qualquer repositório real evita o agente concluir que tem um workspace de código para explorar.
  - As 16 tools (`propose_threat`, `propose_mitigation`, `get_diagram_context`, etc.) viram `sdk.defineTool({ name, description, parameters, execute })`, no mesmo molde de `montarFerramentasDoPi` em `agente-de-run.ts`: `parameters` como JSON Schema (gerado a partir do Zod de cada tool com `zod-to-json-schema`), `execute` chamando a função de serviço real e devolvendo `{ content: [{ type: "text", text }], details: {} }`.
- `ai_service.ts`: consome `session.subscribe(evento => ...)`. Replica o acumulador de `text_delta` por linha do Harness (`DESCARGA_MS = 300`, teto de bloco) e traduz os eventos do Pi (`assistantMessageEvent.delta`, `tool_execution_*`, `message.usage`) para o **mesmo contrato SSE que o frontend já consome**: `data: {"delta": "..."}\n\n`, `data: {"done": true, "message": {...}}\n\n`, `data: {"error": "..."}\n\n`. Nada muda do lado do frontend.
- Comportamentos específicos do SalvaThreat que o Harness não precisa e por isso **não vêm prontos**, precisam ser escritos aqui: retry em rate limit, fallback sem tools quando o gateway rejeita tool-calling schema (Azure/LiteLLM), timeout com mensagem amigável, persistência de `input_tokens`/`output_tokens`/`ai_provider`/`ai_model_name` em `AIMessage`. Portar a lógica de `_is_rate_limit_error`/`_is_tool_schema_error` de `ai_service.py` quase inalterada.
- `ai_config` router (CRUD, test, token-stats) e `ai_conversations` router (11 endpoints: approve/dismiss/approve-all, analyze-diagram, classify-elements) seguem a regra geral de porte 1:1 da seção 4.
- `classify_diagram_elements` (classificação de elementos do draw.io): não precisa de sessão com tools, é uma chamada única pedindo JSON. Pode ir direto pelo `ModelRuntime.getModel(...)` do Pi sem `createAgentSession`, mais simples que replicar o cliente OpenAI/Anthropic cru que o Python usa hoje ali.

**Dependência:** `@earendil-works/pi-coding-agent` é pacote público no npm (confirmado nesta migração: versão atual `0.85.1`; o Harness está pinado em `^0.84.3`). Fixar a mesma versão do Harness no início para reduzir superfície de risco, e subir junto com ele depois que a suíte de paridade da Fase 8 estiver verde.

Ponto de atenção: o comportamento do agente depende do modelo, então a paridade é verificada com o **duplo de servidor local** que o próprio Harness usa em testes (`apoio-openai.ts`, um servidor OpenAI-completions fake), não contra a nuvem. O que se compara: prompt de sistema enviado, tools registradas (nomes, JSON Schemas), sequência de eventos SSE e propostas persistidas no banco.

Testes: `test_ai_analyze.py` portado, mais um `pi-agent-session.test.ts`-style (como o do Harness) que garante que a versão do SDK ainda expõe `getLastAssistantText`/`subscribe`/`abort` — se o Pi renomear algo, esse teste grita aqui, não em produção.

### Fase 9: MCP (1 semana)

`mcp/server.ts`, `mcp/tools.ts` (as tools chamam as mesmas funções de router que o REST, como no Python), `mcp/oauth_provider.ts` (client registration, authorize, code exchange, refresh, revoke, hashing de tokens), `mcp/context.ts`, `mcp_oauth_ui` (3 páginas HTML de login/consentimento).

Ponto de atenção: o SDK TS usa transporte Streamable HTTP com gerenciamento de sessão próprio; o Python monta um ASGI app em `/`. O Hono precisa expor `/mcp/` como rota exata e converter `Request`/`Response` para o transporte do SDK. Testar com Claude Code apontando para `:8002`.

Testes: `test_mcp_oauth.py`, `test_mcp_server.py`.

### Fase 10: Tempo real (0,5 semana)

`collaboration` WebSocket via `hono/bun` `upgradeWebSocket`. Manager de presença por diagrama, autenticação por `token` na query string, broadcast excluindo o remetente.

Testes: `test_collaboration_manager.py`.

### Fase 11: Endurecimento e cutover (1 semana)

- Paridade 175/175 verde, incluindo casos especiais.
- Teste de carga k6 comparativo.
- Segurança: dependências auditadas (`bun audit`), headers, cookies `Secure`/`HttpOnly`/`SameSite` iguais ao Python.
- Docs atualizadas: `installation.md`, `development.md`, `mcp.md`, `ldap.md`, `scim-keycloak.md`, `ci-integration.md`.
- `docker-compose.yml`: `backend` passa a apontar para `backend-bun`; o serviço Python vira `backend-legacy` (desligado por padrão) por **duas releases**.
- Cutover: trocar a porta no Caddy/compose. Tokens JWT e sessões continuam válidos. Rollback é voltar a porta.
- Remoção do Python só depois de duas releases sem regressão reportada.

**Total estimado: 13,5 semanas para uma pessoa**, ou 7,5 a 8,5 semanas com duas pessoas trabalhando em fases independentes (por exemplo, Fase 3 + Fase 5 em paralelo com Fase 1 + Fase 2 + Fase 4, já que a KB e as exportações dependem pouco de auth além do middleware). O uso do Pi SDK com padrão já validado pelo Harness reduz o risco da Fase 8 em relação a integrar os SDKs crus dos provedores do zero, ainda que o tempo de calendário seja um pouco maior (2 semanas em vez de 1,5) por causa do trabalho de adaptar um SDK pensado para agente de codificação a um domínio sem sistema de arquivos.

---

## 7. Mapeamento de compatibilidade de dados

Itens que **precisam** continuar legíveis pelo Bun sem migração de dados:

| Dado | Como é gravado hoje | Estratégia |
|---|---|---|
| Senhas de usuários | bcrypt `$2b$12$` (passlib) | `Bun.password.verify` suporta nativamente |
| JWT em uso | HS256 com `SECRET_KEY` | `jose` com mesma chave e claims (`sub`, `exp`) |
| Chaves de API de IA | Fernet, chave PBKDF2(SECRET_KEY, salt fixo, iterações fixas) | reimplementar Fernet; teste de fixture cruzada |
| Segredos de OIDC/LDAP/Jira | Fernet com chave = SHA-256(SECRET_KEY) em `auth/secrets.py` (derivação **diferente** da de `ai/encryption.py`, que usa PBKDF2) | mesma implementação Fernet com as duas derivações de chave; fixtures cruzadas para cada uma |
| Tokens de API pessoais e SCIM | hash SHA-256 do token | `crypto.subtle.digest` idêntico |
| Tokens OAuth do MCP | hash em `oauth_provider._hash_token` | idêntico |
| `diagram_data` JSON | JSON do ReactFlow em coluna JSON | sem alteração |
| Versões de diagrama | snapshots JSON | sem alteração |
| Tabela `alembic_version` | `v7w8x9y0z1a2` | mantida; Prisma Migrate cria `_prisma_migrations` separado, com a migração `0_baseline` marcada como já aplicada |

---

## 8. Riscos e mitigações

| Risco | Impacto | Mitigação |
|---|---|---|
| Formato de erro diferente quebra o frontend | Alto | Middleware de erro com testes de snapshot contra respostas reais do FastAPI (fase 0) |
| Seed gera KB diferente | Alto (listagens e IDs divergem) | `pg_dump` comparativo das tabelas de KB (fase 3) |
| Regressão em OIDC/LDAP/SCIM | Alto (bloqueia login corporativo) | Cenários end-to-end com Keycloak e OpenLDAP contra os dois backends; manter Python como fallback duas releases |
| Agente de IA se comporta diferente | Médio | Paridade com duplo de servidor local (padrão `apoio-openai.ts` do Harness); system prompt e schemas de tools comparados por hash |
| Pi é um SDK de agente de codificação, não uma lib de chat genérica; pode injetar comportamento/prompt inesperado (ex.: a linha de `cwd`) | Médio | Reaproveitar exatamente as travas já descobertas pelo Harness (`noTools: "builtin"`, `noExtensions`/`noSkills`/`noPromptTemplates`/`noThemes`/`noContextFiles`, `CWD_NEUTRO_DO_PI`); teste que captura o system prompt final e o compara com o esperado |
| Pi é dependência externa de terceiros (não mantida pelo SalvaThreat nem pela Anthropic) — risco de breaking change entre versões | Médio | Pinar a mesma versão do Harness (`0.84.3`), contorno do SDK tipado à mão num único arquivo (`ai/pi-sdk-types.ts`, mesmo padrão de `sessao.ts`), teste "grito" tipo `pi-agent-session.test.ts` que quebra o build se a API mudar |
| MCP: incompatibilidade de transporte/sessão | Médio | Testar com clientes reais (Claude Code, Inspector) na fase 9 |
| Prisma introspecção perde detalhes (constraints, defaults `server_default`, tipos enum do Postgres) | Médio | Revisão manual modelo a modelo do `schema.prisma` gerado contra `app/models/*.py` + `pg_dump --schema-only` diff entre banco migrado pelo Alembic e banco criado do zero pelo Prisma Migrate |
| Bibliotecas TS menos maduras (ldapts, docx) | Médio | Spike de 1 dia em cada uma antes da fase correspondente; alternativa listada na seção 2 |
| Escopo cresce com "melhorias" | Médio | Regra 6: nenhuma melhoria durante o porte |
| Dois backends vivos por muito tempo | Baixo | Prazo fixo de duas releases para remover o Python |

---

## 9. Pré-requisitos e ambiente

- Bun 1.3.12 (já instalado nesta máquina), Node 24 (só para tooling que ainda exija).
- Postgres 16 e Redis 7 do `docker-compose.yml` atual.
- Banco `salvathreat_test` para `bun test` e para a paridade.
- CI (`.github/workflows/ci.yml`) ganha jobs: `bun-lint`, `bun-test`, `parity` (sobe os dois backends em serviços do workflow).

---

## 10. Primeiros passos concretos (Fase 0, dia 1)

```bash
cd salvathreat-app
mkdir backend-bun && cd backend-bun
bun init -y
bun add hono @hono/zod-openapi zod jose ioredis pino prisma @prisma/client
bun add -d @biomejs/biome @types/bun
bunx prisma db pull --url postgresql://salvathreat:salvathreat_dev@localhost:5455/salvathreat
bunx prisma generate
# baseline: marca o schema introspeccionado como já aplicado, sem gerar migração nova
mkdir -p prisma/migrations/0_baseline
bunx prisma migrate diff --from-empty --to-url postgresql://salvathreat:salvathreat_dev@localhost:5455/salvathreat --script > prisma/migrations/0_baseline/migration.sql
bunx prisma migrate resolve --applied 0_baseline
```

Em seguida: `src/config.ts`, `src/main.ts` com `/health`, Dockerfile, serviço `backend-bun` no compose, harness de paridade em `tests/parity/run.ts`. Para o SDK do agente de IA (Fase 8), o mesmo princípio: `bun add @earendil-works/pi-coding-agent@0.84.3` (mesma versão pinada do Harness) e copiar o contorno de tipos de `Harness/backend/src/lib/chat/sessao.ts` como ponto de partida em `src/ai/pi-sdk-types.ts`.

---

## 11. Correções pendentes no Python encontradas durante o levantamento

Registradas aqui para que sejam corrigidas nos dois lados (regra 6):

1. `alembic/versions/v7w8x9y0z1a2_add_ldap_auth.py` apontava para a revisão inexistente `u6v7w8x9y0z1`. Corrigido localmente para `v1w2x3y4z5a6` (ainda não commitado). Sem isso, instalação limpa da `main` não sobe.
2. `backend/pyproject.toml` declara licença MIT, mas o projeto é Apache 2.0.
