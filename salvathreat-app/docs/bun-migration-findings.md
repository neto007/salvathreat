# Achados durante a migração para Bun

Por `docs/bun-migration-plan.md` §4 regra 6: bugs e divergências encontrados durante o
porte são registrados aqui, não corrigidos silenciosamente durante o porte. Uma correção,
se decidida, é um PR separado que toca os dois backends.

## Fase 0/1 (fundação + auth + products)

### 1. Migração Alembic da LDAP apontava para revisão inexistente — CORRIGIDO

`backend/alembic/versions/v7w8x9y0z1a2_add_ldap_auth.py` (PR #28) tinha
`down_revision = "u6v7w8x9y0z1"`, revisão que não existe em nenhum arquivo do repositório.
Isso quebra `alembic upgrade head` em qualquer instalação limpa da `main`: o container do
backend entra em loop de restart com `KeyError: 'u6v7w8x9y0z1'`.

A cadeia real tem como head anterior `v1w2x3y4z5a6` (tabelas OAuth do MCP, commit
`5f9b126`). Corrigido no branch `fix/ldap-migration-chain`, commit `251515c`, ainda não
mesclado.

### 2. `products.py`: bypass de admin usa `role`, não `effective_role` — PORTADO COMO ESTÁ

`list_products` e `delete_product` checam `current_user.role != UserRole.ADMIN.value`
(o papel direto do usuário), enquanto `can_access_product`/`can_edit_product` — usadas
pelos outros endpoints do mesmo router — checam `effective_role` (papel direto **ou**
papel de qualquer grupo do usuário, o que for mais permissivo).

Consequência prática: um usuário que só é admin via papel de grupo (não no campo `role`
da própria conta) consegue editar qualquer produto (via `can_edit_product`), mas **não**
aparece a lista completa em `GET /products` nem consegue apagar o produto de outra
pessoa em `DELETE /products/{id}` — nos dois casos cai no ramo de usuário comum.

Portado para `backend-bun/src/routers/products.ts` exatamente como está no Python
(comentário `NOTE: role, not effectiveRole` nos dois pontos), para manter a paridade
comportamental entre os dois backends. Se for para corrigir, decidir separadamente e
tocar os dois backends no mesmo PR.

### 3. Introspecção do Prisma não reproduz `onupdate=func.now()` do SQLAlchemy — CORRIGIDO

`onupdate=func.now()` é um comportamento do lado do ORM (SQLAlchemy adiciona a coluna ao
`SET` do UPDATE), não um trigger de banco — `prisma db pull` não tem como enxergar isso
na introspecção, então todo `updated_at` chegou como `DateTime @default(now())` sem mais
nada.

Achado ao vivo: um `PUT /api/products/{id}` no backend Bun deixava `updated_at`
inalterado, enquanto o mesmo endpoint no Python, na mesma linha do banco, avançava
corretamente. Comparado lado a lado com `curl` contra os dois backends antes de
perceber a causa.

Corrigido adicionando `@updatedAt` aos 14 campos `updated_at` do
`backend-bun/prisma/schema.prisma` que correspondem 1:1 aos 14 usos de
`onupdate=func.now()` em `backend/app/models/*.py` (confirmado por contagem). Comentário
no topo do schema documenta isso para sobreviver a um futuro `prisma db pull` sem
reaplicar a correção. Coberto por `tests/unit/http-contract.test.ts`.

### 4. Precisão de timestamp: microssegundos vs milissegundos

Python serializa `created_at`/`updated_at` com microssegundos:
`2026-09-11T00:38:33.908741Z`. `Date.prototype.toISOString()` do JS só tem precisão de
milissegundo: `2026-09-11T00:38:33.908Z`. Confirmado nos dois sentidos (token emitido por
um backend, `/me` lido no outro): o valor semântico bate, os dois últimos três dígitos de
precisão se perdem.

Isso é uma limitação estrutural de `Date` do JavaScript contra `datetime` do Python, não
um bug de lógica — resolver de verdade exigiria trafegar o timestamp como string bruta do
Postgres em vez de passar por `Date` (Prisma tem `queryRaw`/`$extends` para isso, mas dói
em toda leitura). Não resolvido nesta sessão; se a paridade byte-a-byte de timestamp for
exigida por algum consumidor (não é o caso do frontend React atual, que só faz
`new Date(x)`), tratar no `main.ts` como serializador global.

### 5. Formato de erro 422: cobertura parcial

`backend-bun/src/errors.ts::zodToFastApiDetail` cobre os dois casos dominantes de erro
Pydantic (`missing`, `<tipo>_type`) e verificou-se que reproduzem exatamente o que o
FastAPI devolve para esses casos. Pydantic v2 tem dezenas de outros valores de `type`
(formato de e-mail inválido, enum fora do conjunto, validador customizado como a regra de
força de senha) que ainda caem no `fallback` genérico do mapeador, com o código e
mensagem do Zod, não os do Pydantic. Mapear caso a caso conforme cada schema for portado
e verificar na suíte de paridade — não adivinhar aqui.

## Como isto se conecta ao plano

Achados 1 e 3 foram corrigidos porque bloqueavam a funcionalidade básica (subir a
aplicação; UPDATE funcionar). Achado 2 foi deliberadamente **não** corrigido, para manter
paridade comportamental — ver regra 6 do plano. Achados 4 e 5 são lacunas conhecidas e
documentadas, não bugs escondidos.

## Fase 2 (groups, api_tokens, notifications, approvals, audit)

### 6. Erro 422 de campo obrigatório do tipo enum: `z.enum()` sozinho não vira "missing" — CORRIGIDO (só no schema novo)

Ao portar `schemas/group.py::GroupCreate` (campo `role: Role`, obrigatório, sem
default) para `schemas/group.ts::GroupCreateSchema`, um `role: GroupRoleSchema` puro
(`z.enum([...])`) faz o Zod devolver, quando a chave `role` está ausente do corpo,
`{"code": "invalid_value", "message": "Invalid option: expected one of ..."}` — não
`{"code": "invalid_type", "message": "...received undefined"}`. `zodToFastApiDetail`
(`backend-bun/src/errors.ts`) só reconhece a segunda forma para mapear em
`{"type": "missing", "msg": "Field required"}`, que é o que o FastAPI/Pydantic real
devolve (confirmado ao vivo: `curl -X POST /api/groups -d '{"name":"x"}'` no backend
Python retorna `{"detail":[{"type":"missing","loc":["body","role"],"msg":"Field
required","input":{"name":"x"}}]}`). Sem o ajuste, o Bun devolvia `"type":
"invalid_value"` para esse mesmo caso — quebra de contrato para o cenário mais comum de
todos (campo obrigatório esquecido).

Corrigido *apenas dentro do novo schema* (`backend-bun/src/schemas/group.ts`), sem tocar
`errors.ts` (arquivo compartilhado, outros agentes mexendo em paralelo): o campo usa
`z.string().pipe(GroupRoleSchema)` em vez de `GroupRoleSchema` puro. Como `z.string()`
roda primeiro no pipe, um valor ausente (`undefined`) já falha ali com o `invalid_type`
"received undefined" que `zodToFastApiDetail` reconhece; só um valor presente mas fora do
enum chega a passar pelo `GroupRoleSchema` e cair no fallback genérico do achado #5 (que
continua sem mapear exatamente a mensagem/tipo do Pydantic para enum inválido — não
resolvido aqui, mesma lacuna documentada). Coberto por
`backend-bun/tests/unit/groups.test.ts` ("missing required field -> 422 Pydantic-shaped
detail"). Qualquer outro schema novo com campo enum **obrigatório** (sem
`.nullable().optional()`) precisa da mesma técnica — os enums opcionais já portados
(ex.: `ProductStatusSchema` em `schemas/product.ts`) não sofrem disso porque
`.optional()` já intercepta o `undefined` antes de chegar no enum.

### 7. `groups.py`, `api_tokens.py`, `notifications.py`, `approvals.py`, `audit.py` — sem a inconsistência `role`/`effective_role` do achado #2

Diferente de `products.py`, nenhum destes cinco routers mistura `current_user.role` com
`current_user.effective_role`: todos os checks de admin usam `require_admin` (que checa
`effective_role`), e os checks de posse/colaborador de produto em `audit.py` usam
`can_access_product` (idem). Portado 1:1 sem quirks de permissão adicionais a registrar.

### 8. `api_tokens.py`: `secrets.token_urlsafe(32)` confirmado byte-a-byte compatível com `crypto.randomBytes(32).toString("base64url")`

Verificado ao vivo contra o Python (`ta_DegwUeXF__iH3TcxOvRHg1OhDkL0ggI9HWspfPkLl2M`,
43 caracteres após o prefixo `ta_`, alfabeto base64url sem padding) e por teste
(`backend-bun/tests/unit/api-tokens.test.ts`): mesmo comprimento, mesmo alfabeto, e o
`prefix` armazenado é sempre os 10 primeiros caracteres do token bruto (`"ta_"` + 7).
Não é um bug, só uma confirmação registrada porque a tarefa pedia atenção extra a essa
geração (fonte de aleatoriedade, prefixo, charset) antes de portar.

## Fase 1/2 (users, collaborators)

### 9. `schemas/user.py::_validate_password` retorna no primeiro erro; `PasswordSchema` do Zod (já existente) reporta todos — corrigido só no consumidor, não no schema compartilhado

`_validate_password` (Python) é uma sequência de `if`/`raise` que devolve no primeiro
critério que falhar, então o Pydantic sempre expõe **um único** erro
`{"type":"value_error","msg":"Value error, <regra>",...,"ctx":{"error":{}}}` — confirmado
ao vivo (`POST /api/users` com `"password":"weak"` no Python retorna exatamente um item em
`detail`). `PasswordSchema` em `backend-bun/src/schemas/user.ts` (já existente antes desta
sessão, reaproveitado como pedido) encadeia `.min(8,...)` + quatro `.refine()`
independentes — o Zod não interrompe no primeiro que falha, então uma senha como `"weak"`
gerava até 4 issues no Bun contra 1 no Python, e nenhuma delas tinha o formato
`value_error`/`ctx` do Pydantic (achado #5 já documentava essa lacuna genérica).

Também confirmado ao vivo: um `Literal[...]` inválido (ex.: `role` de usuário ou de
colaborador) devolve no Python `{"type":"literal_error","msg":"Input should be 'admin',
'standard' or 'read_only'","ctx":{"expected":"..."}}` — outro caso do fallback genérico do
achado #5.

Como `users.py`/`collaborators.py` são os primeiros routers a de fato exercitar esses dois
formatos em produção (o único uso anterior de `PasswordSchema`, em `auth.ts::register`,
nunca chega a validar o corpo — a rota sempre lança 403 antes), resolvido *sem tocar
`errors.ts`* (arquivo compartilhado com outros agentes portando routers em paralelo, ver
achado #6 para o mesmo cuidado): `parsePydanticJsonBody` em
`backend-bun/src/schemas/user.ts` envolve `zodToFastApiDetail` e (a) reduz a um único
issue por campo de senha (`password`/`new_password`), remapeado para o formato
`value_error`/`ctx:{error:{}}`, e (b) remapeia qualquer issue Zod `invalid_value` (enum)
para `literal_error`/`ctx:{expected:...}`, replicando o formato de mensagem do Pydantic
(`'a', 'b' or 'c'`). Usado por `routers/users.ts` e `routers/collaborators.ts`. Coberto por
`tests/unit/users.test.ts` e `tests/unit/collaborators.test.ts`. Se outro router precisar
do mesmo tratamento, ou generalizar isso para `errors.ts` for decidido, é um PR à parte que
toca o arquivo compartilhado deliberadamente, não um efeito colateral desta sessão.

### 10. `collaborators.py::can_manage_collaborators` não tem bypass de admin — nem `role`, nem `effective_role` — PORTADO COMO ESTÁ

Diferente de toda outra checagem de permissão de produto/colaborador no código (`can_edit_product`,
`can_access_product`, `require_admin`, todas com bypass explícito para admin), `can_manage_collaborators`
(usada por `add_collaborator`, `update_collaborator`, `remove_collaborator`) só permite:
(a) o dono do produto (`product.user_id == user.id`), ou (b) um colaborador cuja própria
linha tem `role == "owner"`. Não há `if user.role == ADMIN` nem `if user.effective_role ==
ADMIN` em lugar nenhum da função.

Consequência prática, confirmada ao vivo (`admin@acme.com` contra um produto de outro
usuário, sem ser dono nem colaborador): `POST /api/products/{id}/collaborators` com o
token do admin devolve `403 {"detail":"Not authorized to manage collaborators"}` — um
admin "de verdade" (role `admin` na própria conta, não só via grupo) não consegue
adicionar/editar/remover colaboradores de um produto alheio a menos que o dono o torne
colaborador com `role="owner"` primeiro. Muito provavelmente não intencional, mas portado
para `backend-bun/src/routers/collaborators.ts::canManageCollaborators` exatamente como
está (comentário `NOTE: no admin bypass at all here` nos três pontos de uso), por regra 6
do plano. Coberto por `tests/unit/collaborators.test.ts` ("admin (not owner, not
collaborator) -> 403 adding a collaborator").

### 11. `collaborators.py::list_collaborators` tem a mesma lacuna de admin; `list_product_members` tem bypass, mas via `role`, não `effective_role` (mesmo padrão do achado #2, arquivo diferente)

`list_collaborators` (`GET /products/{id}/collaborators`) checa acesso só como "dono do
produto OU qualquer colaborador" — sem nenhuma checagem de papel, nem `role` nem
`effective_role`. Confirmado ao vivo: o mesmo admin do achado #10, contra o mesmo produto
alheio, recebe `403 {"detail":"Not authorized to view collaborators"}` ao tentar listar os
colaboradores.

Já `list_product_members` (`GET /products/{id}/members`, usada para popular o seletor de
aprovador) **tem** bypass de admin — mas, como `products.py::list_products`/
`delete_product` (achado #2), checa `current_user.role == UserRole.ADMIN.value`, não
`effective_role`. Confirmado ao vivo: o mesmo admin recebe `200` com a lista completa via
`/members` no mesmo produto onde `/collaborators` devolveu `403`. Um usuário que só é
admin via papel de grupo (não no campo `role` da própria conta) cairia no ramo de usuário
comum aqui, igual ao achado #2.

Ambos portados como estão para `backend-bun/src/routers/collaborators.ts` (comentários
`NOTE: no role check at all here` e `NOTE: role, not effectiveRole`, respectivamente).
Coberto por `tests/unit/collaborators.test.ts`. Se for para unificar esses três
comportamentos (achados #2, #10, #11) num bypass de admin consistente via
`effective_role`, é uma decisão de produto para PR separado tocando os dois backends —
não decidida nem aplicada nesta sessão.

## Fase 3 (base de conhecimento: frameworks, threats, mitigations, models)

### 16. `frameworks.py`/`threats.py`/`mitigations.py`: bypass de posse usa `is_superuser`, um campo legado, não `effective_role` — PORTADO COMO ESTÁ

Nos três routers, todo check de "dono ou pode ignorar a posse" (`GET`/`PUT`/`DELETE` de um
recurso custom, e os dois ramos "Only admins can update/delete standard ...") usa
`current_user.is_superuser` — uma coluna booleana legada (`backend/app/models/user.py:21`)
que existia **antes** do sistema de RBAC (`role`/`effective_role`). Nenhum desses pontos usa
`effective_role`, diferente de `require_standard_or_admin` (usado nos mesmos routers para o
gate de escrita inicial), que usa `effective_role` corretamente.

`is_superuser` foi preenchida uma única vez, por migration, quando o RBAC foi introduzido
(`backend/alembic/versions/a1b2c3d4e5f6_add_rbac_and_invitations.py:34`: `UPDATE users SET
role = 'admin' WHERE is_superuser = true`) e nunca mais é sincronizada com `role`.
Confirmado ao vivo na base compartilhada: `admin@acme.com` (usuário semente) tem
`is_superuser = true` e `role = 'admin'`, mas nada impede a existência de um usuário com
`role = 'admin'` (direto ou via grupo) e `is_superuser = false`.

Consequência prática, coberta por teste (`tests/unit/knowledge-base.test.ts`, "role=admin
but is_superuser=false cannot update a standard framework"): um usuário assim passa em
`require_standard_or_admin` (pode criar frameworks/threats/mitigations custom) mas recebe
`403 {"detail":"Only admins can update standard frameworks"}` (e o equivalente em
threats/mitigations, e ao tentar editar/apagar o recurso custom de outra pessoa) — o mesmo
tipo de inconsistência `role`-vs-`effective_role` do achado #2, só que aqui é
`is_superuser`-vs-`effective_role`, um terceiro sinal de "é admin" no código-fonte.

Portado como está para `backend-bun/src/auth/is-superuser.ts` (novo módulo, `isSuperuser(userId)`,
uma consulta Prisma por chamada) e usado em `frameworks.ts`, `threats.ts`, `mitigations.ts`
exatamente nos mesmos pontos do Python. Não adicionado a `AuthUser`/`auth/types.ts`
(arquivo compartilhado, outros agentes com trabalho em paralelo) por ser específico demais
desses três routers. Se for para unificar os três sinais de admin (`role` cru, `effective_role`,
`is_superuser`) num só, é uma decisão de produto para PR separado tocando os dois backends.

### 17. `models.py`: nenhum endpoint checa papel ou posse — nem `require_standard_or_admin`, nem dono do diagrama — PORTADO COMO ESTÁ

Diferente de todo outro router até agora, `create_model`/`get_model`/`list_diagram_models`/
`update_model`/`delete_model`/`list_all_models` dependem só de `get_current_user` (estar
logado). Não há `require_standard_or_admin` nem checagem de acesso ao produto/diagrama dono
do modelo — um usuário `read_only` pode criar, editar e apagar o modelo de threat modeling
de qualquer diagrama, inclusive de um produto privado de outra pessoa, e `list_all_models`
(cujo docstring diz "for admin purposes") não tem checagem de admin nenhuma. Confirmado por
leitura do código-fonte (nenhuma chamada a `require_standard_or_admin`/`can_access_product`
em `backend/app/routers/models.py`) e coberto por teste em
`tests/unit/models.test.ts` ("no role check enforced (documented quirk)").

Portado como está para `backend-bun/src/routers/models.ts` (comentário no topo do arquivo).
Provavelmente uma lacuna de autorização não intencional (modelos deveriam herdar o controle
de acesso do diagrama/produto, como `diagram_threats.py`/`diagram_mitigations.py` fazem via
`can_access_product`/`can_edit_product`), mas por regra 6 do plano não é corrigida aqui —
decisão de produto para PR separado tocando os dois backends.

### 18. `frameworks.py::delete_framework` depende de cascade do ORM do SQLAlchemy, não do banco — replicado manualmente

O router só apaga explicitamente os `models` que referenciam o framework antes de apagar o
framework (porque `models.framework_id` é `NOT NULL` sem cascade no banco). Mas
`Framework.threats`/`Framework.mitigations` têm `cascade="all, delete-orphan"`
(`backend/app/models/framework.py:22-23`), e `Threat.diagram_threats`/
`Mitigation.diagram_mitigations` idem (`threat.py:29`, `mitigation.py:28`) — então, de forma
invisível no código do router, o SQLAlchemy também apaga toda threat/mitigation do framework
e todo `diagram_threat`/`diagram_mitigation` que as referenciava, no mesmo `db.delete()` +
`db.commit()`. Nada disso é `ON DELETE CASCADE` no banco (confirmado em `schema.prisma`:
`threats.framework_id`/`mitigations.framework_id` são `onDelete: NoAction`), então um
`prisma.frameworks.delete()` simples bateria em violação de FK (500) onde o Python devolve
204. O mesmo vale para `threats.py::delete_threat` (cascade em `Threat.diagram_threats`) e
`mitigations.py::delete_mitigation` (cascade em `Mitigation.diagram_mitigations`).

Replicado manualmente com `prisma.$transaction` em `frameworks.ts`, `threats.ts` e
`mitigations.ts` (apagando primeiro os `diagram_mitigations`/`diagram_threats`
dependentes, na ordem correta, antes do recurso pai) — não é uma "correção" do Python, é a
reprodução do mesmo efeito líquido que o ORM produz lá, para não regredir de 204 para 500.
Coberto por `tests/unit/knowledge-base.test.ts` ("DELETE /frameworks/:id cascades its
threats/mitigations"). `models.py::delete_model` não precisou disso: `diagram_threats.model_id`/
`diagram_mitigations.model_id` são `onDelete: Cascade` de verdade no banco.

## Fase 4 (attack, search, analytics)

### 12. `search.py` usa `role` para o bypass de admin; `analytics.py` usa `effective_role` para o mesmo propósito — e o docstring de `analytics.py` afirma o contrário

`search.py::global_search` decide os produtos acessíveis com
`if current_user.role == UserRole.ADMIN.value` (mesmo padrão do achado #2:
`products.py`). Já `analytics.py::_accessible_product_ids` decide com
`if user.effective_role == UserRole.ADMIN.value` — e o docstring dessa função diz
literalmente: *"Mirrors the access rule used by the search router so the two stay
consistent; admins see everything."* Isso não é verdade: os dois routers usam campos
diferentes para a mesma decisão. Consequência prática: um usuário que só é admin via papel
de grupo (não no campo `role` da própria conta) vê o portfólio completo em
`GET /analytics/portfolio` (bypass via `effective_role`), mas **não** vê todos os produtos
em `GET /search` (bypass via `role`, não concedido) — os dois endpoints discordam sobre
quem é "admin" para o mesmo usuário.

Portado exatamente como cada arquivo Python se comporta de fato (não como o comentário de
`analytics.py` afirma): `backend-bun/src/routers/search.ts` checa `user.role === "admin"`
(comentário `NOTE: role, not effectiveRole`), `backend-bun/src/routers/analytics.ts`
checa `user.effectiveRole === "admin"` (comentário apontando a divergência com
`search.ts`). Se for para unificar, é decisão de produto para PR separado tocando os dois
backends, junto com os achados #2, #10 e #11.

### 13. `search.py`: parâmetro de query `limit` é aceito e validado, mas nunca usado

`global_search` declara `limit: int = Query(default=20)` e o FastAPI valida esse
parâmetro normalmente (confirmado ao vivo: `GET /api/search?q=ab&limit=abc` retorna
`422 int_parsing` em `loc: ["query","limit"]`), mas o corpo da função nunca lê `limit` —
o número de resultados por categoria é sempre `per_category = 5`, um valor fixo. Ou seja,
um cliente que passe `?limit=100` esperando mais resultados por categoria não recebe
efeito nenhum. Portado como está em `backend-bun/src/routers/search.ts` (o parâmetro é
parseado e validado só para preservar o 422 de parity; o valor é descartado, com
comentário apontando o dead code). Coberto por
`backend-bun/tests/unit/search.test.ts` ("`limit` is validated but never actually used").

### 14. `data/attack_techniques.py`: a técnica `T1006` tem a URL de `T1070`

A entrada `{"technique_id": "T1006", "name": "Repudiation / Indicator Removal", ...}`
(`backend/app/data/attack_techniques.py:94-96`) aponta para
`https://attack.mitre.org/techniques/T1070/` — a URL da técnica T1070 ("Indicator
Removal"), não da T1006 (que no catálogo real do MITRE ATT&CK é "Data Staged", de uma
tática completamente diferente). Muito provavelmente uma transcrição equivocada ao montar
o catálogo curado original (T1006 não existe mais nas táticas Enterprise atuais do MITRE
com esse nome; parece uma confusão entre o antigo `T1070` e `T1006`). Dado de referência
estático, então não afeta nenhuma lógica de negócio além do link exibido ao usuário.
Portado byte a byte em `backend-bun/src/data/attack-techniques.ts` (comentário no arquivo
apontando a divergência) — não corrigido, por regra 6 do plano.

### 15. `analytics.py`: `stale_diagrams[].last_updated` usa `datetime.isoformat()` cru (`+00:00`), não a convenção `Z` do resto da API

Todo outro timestamp serializado pela API Python passa pelo encoder padrão do
Pydantic/`jsonable_encoder`, que renderiza um `datetime` timezone-aware como
`...Z` (confirmado em `GET /api/products`, `GET /api/auth/me`, etc. — ex.:
`"2026-09-10T23:40:27.665559Z"`). `analytics.py::portfolio_analytics`, porém, monta
`last_updated` chamando `.isoformat()` diretamente no objeto `datetime` dentro de um
dict simples (não um `BaseModel`), o que produz o sufixo `+00:00` em vez de `Z`.
Confirmado ao vivo com um diagrama com `updated_at` retroagido via SQL direto:
`GET /api/analytics/portfolio` devolveu
`"last_updated": "2026-02-23T01:19:43.181414+00:00"`. É uma inconsistência genuína do
código-fonte Python (não um artefato do porte), já que o resto da API segue a convenção
`Z`. Portado como está em `backend-bun/src/routers/analytics.ts::isoOffset` (que força o
sufixo `+00:00` só neste campo, em vez de aplicar a convenção `Z` de
`schemas/product.ts::serializeProduct` e afins) — comentário no código aponta a
divergência. Combinado com o achado #4 (perda de precisão de microssegundo do `Date` do
JS): o valor semântico bate, mas nem a precisão nem o sufixo de fuso horário são
idênticos byte a byte ao Python nesse campo específico.

## Fase 4 (diagrams, diagram-versions, diagram-threats, diagram-mitigations, component-templates)

### 19. Testes que apagam produto/diagrama direto não bastam: `diagrams -> products`, `models`/`diagram_threats`/`diagram_mitigations` -> `diagrams` são `NoAction`, não cascade

*(Renumerado de #12 para #19 — colidia com o #12 já usado pela seção "Fase 4 (attack,
search, analytics)", escrita em paralelo por outro agente sem eu conferir a cauda do
arquivo antes de anexar. Conteúdo inalterado.)*

Achado ao vivo rodando a suíte duas vezes: `tests/unit/diagrams.test.ts::afterAll` fazia só
`prisma.products.delete({where:{id}}).catch(() => {})` — o delete falhava por violação de
FK (produto ainda tinha diagrama; diagrama ainda tinha o `models` criado direto via
Prisma no `beforeAll`) e o `.catch()` engolia o erro em silêncio. Resultado: duas linhas
`bun-test-diagrams-product` órfãs sobreviveram entre execuções, achadas só por checar a
tabela manualmente depois. Corrigido apagando na ordem certa (mitigations/threats/models
antes de diagrama, diagrama antes de produto) em vez de confiar em cascade. Mesma classe
de bug se repetiu em `tests/unit/collaborators.test.ts` (o efeito colateral
`notifyInvitation` deixava linhas em `notifications` que nada limpava) — corrigido do
mesmo jeito.

**Lição geral para o resto do porte**: qualquer teste que crie dados com efeitos em
cascata (diagrama com threats/mitigations/models, convite que dispara notificação) precisa
listar explicitamente toda tabela afetada no `afterAll`, na ordem de dependência de FK —
`.catch(() => {})` sozinho não é limpeza, é uma forma de esconder o vazamento. Vale
conferir `prisma/schema.prisma` por `onDelete: NoAction` antes de assumir que apagar o
pai basta.

### 20. `products.py`/`diagrams.py`: mesma inconsistência `role`/`effective_role` do achado #2 também em `diagrams.py::list_diagrams`

*(Renumerado de #13 para #20 pelo mesmo motivo do achado #19 acima.)*

`list_diagrams` (backend/app/routers/diagrams.py) tem exatamente o mesmo padrão do
achado #2: `current_user.role != UserRole.ADMIN.value` em vez de `effective_role`,
enquanto `get_diagram`/`create_diagram`/`update_diagram`/`delete_diagram` no mesmo
arquivo usam `can_access_product`/`can_edit_product` (que checam `effective_role`).
Portado como está em `backend-bun/src/routers/diagrams.ts` (mesmo comentário
`NOTE: role, not effectiveRole`). `diagram_threats.py` e `diagram_mitigations.py` têm o
mesmo padrão no filtro de acesso de `list_diagram_threats`/`list_diagram_mitigations` —
também portado como está nos respectivos routers Bun.

## Fase 7 (SCIM)

### 21. `users.is_superuser` (e provavelmente outros booleanos com `default=` do SQLAlchemy, não `server_default=`) não tem default visível ao Prisma — mesma classe do achado #3, agora em CREATE

`backend/app/models/user.py::is_superuser = Column(Boolean, default=False, nullable=False)`.
`default=False` é aplicado pelo SQLAlchemy no lado do Python ao montar o INSERT — não é um
`DEFAULT` de coluna no Postgres. `prisma db pull` só vê o que está no banco, então
`is_superuser` chegou ao `schema.prisma` como `Boolean` obrigatório, sem `@default`.

Achado ao vivo: `POST /scim/v2/Users` (backend-bun/src/routers/scim.ts, porte de
`scim.py::create_user`) chamava `prisma.users.create()` sem passar `is_superuser`,
igual o Python faz (`UserModel(username=..., email=..., role="standard", is_active=True,
hashed_password=None)` também omite `is_superuser`, confiando no default do SQLAlchemy).
Resultado no Bun: `PrismaClientValidationError: Argument is_superuser is missing`, 500 em
vez de 201, capturado pela suíte de teste (`tests/unit/scim.test.ts`) na primeira
tentativa de criar um usuário via SCIM.

Corrigido passando `is_superuser: false` explicitamente em `scim.ts::create_user`. Vale
notar que `routers/users.ts` (porte de `users.py`, agente separado) **já** tinha o mesmo
cuidado com um comentário quase idêntico — ou seja, o padrão já era conhecido de um outro
ponto de criação de usuário antes deste achado ser documentado aqui. Deixando registrado
como lição geral: **todo `Column(..., default=<valor Python>, server_default=None)`** do
SQLAlchemy (busca por `default=` sem `server_default=` em `backend/app/models/*.py`)
precisa do mesmo tratamento manual em qualquer `prisma.<model>.create()` novo — não é só
`onupdate=func.now()` (achado #3) que a introspecção não vê; é qualquer default do lado
do ORM, em qualquer direção (create ou update).

## Fase 9 (integrations — Jira)

### 22. `integrations.py` usa o esquema de Fernet com PBKDF2 (`app/ai/encryption.py`), NÃO o esquema SHA-256 (`app/auth/secrets.py`) — apesar do que se esperaria por analogia com OIDC/LDAP

O plano original desta tarefa presumia que o token do Jira (`UserIntegration.jira_token_encrypted`)
usaria o mesmo esquema de derivação de chave Fernet já portado para `backend-bun/src/auth/secrets.ts`
(SHA-256 de `SECRET_KEY`, usado por `app/auth/secrets.py` para `client_secret` de OIDC e
`bind_password` de LDAP). Não é o caso: `backend/app/routers/integrations.py` importa
explicitamente `from app.ai.encryption import encrypt_api_key, decrypt_api_key` — o mesmo
módulo usado para as chaves de API dos provedores de IA, que deriva a chave via
`PBKDF2HMAC(SHA256, 100_000 iterações, salt=sha256(SECRET_KEY)[:16])`, não via SHA-256 puro.

Confirmado ao vivo, não por leitura de código só: peguei o `jira_token_encrypted` real de uma
config salva pelo backend Python no banco compartilhado
(`gAAAAABqo1v6EqhI7FWpDdYV_0UrC4Gr-4IibKV4tAtrxiu0D1KIJh1_Vn4fHLjdPWTsKPtmkVfwo6XFQ-S278c75uqGv-GXgudJxzucB1Lfj-n8GLOMC9w=`,
texto plano `supersecrettoken123`) e tentei descriptografá-lo dentro do próprio container
`salvathreat-backend` (mesmo `SECRET_KEY` de runtime) dos dois jeitos: com
`app.auth.secrets._fernet()` (SHA-256) deu `cryptography.exceptions.InvalidSignature`; com
`app.ai.encryption.decrypt_api_key` (PBKDF2) decodificou certinho. Ou seja, mesmo dentro do
próprio processo Python, os dois esquemas não são intercambiáveis — a suposição de "OIDC e
Jira devem usar o mesmo esquema" era falsa.

Portado criando um módulo novo, `backend-bun/src/ai/encryption.ts` (espelha o caminho
`app/ai/encryption.py`), em vez de reaproveitar `auth/secrets.ts` — que continua correto para
OIDC/LDAP, mas errado para Jira (e, presumivelmente, para quando `ai_config.py` for portado,
já que é o mesmo módulo Python para as duas coisas). `routers/integrations.ts` importa de
`../ai/encryption`, não de `../auth/secrets`. Round-trip verificado nos dois sentidos contra o
backend Python ao vivo (descriptografar o valor real acima, e também criptografar um valor
novo com `ai/encryption.ts` e descriptografá-lo dentro do container Python) — coberto em
`tests/unit/integrations.test.ts` ("encryption is compatible with a real value encrypted by
the live Python backend").

### 23. `auth/secrets.ts` (esquema SHA-256, já portado por outro agente) tinha um bug de padding de base64url que quebrava a interoperabilidade num sentido só — CORRIGIDO

Ao verificar o esquema de criptografia para este achado, testei também o módulo já existente
`backend-bun/src/auth/secrets.ts` (usado para `client_secret` de OIDC / `bind_password` de
LDAP) quanto à compatibilidade byte-a-byte com `cryptography.fernet.Fernet`, já que a tarefa
original presumia que eu reaproveitaria esse módulo para o Jira. `encryptSecret()` codifica o
token final com `Buffer#toString("base64url")`, que no Node **remove o padding** (`=`) — mas
`base64.urlsafe_b64encode` do Python **mantém** o padding, e um token Fernet real sempre tem
comprimento múltiplo de 4 em base64 (todo o payload antes do HMAC tem tamanho fixo + múltiplo
de 16 do AES-CBC). Confirmado ao vivo: `encryptSecret("padding-check-oidc")` gera um token de
comprimento `% 4 == 3` (faltando exatamente 1 `=`); tentar descriptografar esse token dentro do
container `salvathreat-backend` com `app.auth.secrets.decrypt_secret` falha com
`binascii.Error: Incorrect padding` antes mesmo de chegar na verificação de HMAC. O caminho
inverso (Bun descriptografando um token gerado pelo Python) funciona normalmente — `Buffer.from(str,
"base64url")` do Node tolera padding ausente ou presente na decodificação; só a *codificação*
do Bun está sem padding.

Impacto prático: durante o período de migração, com os dois backends ativos contra o mesmo
banco, se o backend Bun (quando `oidc-providers.ts`/`ldap-providers.ts` estiverem no ar) salvar
um `client_secret`/`bind_password` novo, o backend Python antigo não vai conseguir descriptografá-lo
de volta (ficaria com login OIDC/LDAP quebrado até o corte final para o Bun) — quebra numa
direção só, o que é fácil de não perceber testando só "Bun decripta o que o Python cifrou".

**Atualização — corrigido**: ao portar o login LDAP (`ldap_auth.py` → `services/ldap.ts`), que
depende deste módulo para decifrar `bind_password_encrypted`, apliquei o mesmo fix que
`ai/encryption.ts` já usava: `b64urlEncode` agora repadda com `=` até múltiplo de 4 antes de
devolver o token. Reverificado ao vivo nos dois sentidos contra o container `salvathreat-backend`
(`/app/.venv/bin/python3 -c "from app.auth.secrets import encrypt_secret/decrypt_secret"`):
um valor cifrado no Bun decifra certo no Python, e vice-versa. Coberto por
`backend-bun/tests/unit/secrets.test.ts`.

### 24. `integrations.py`: nenhum endpoint checa papel — nem `require_standard_or_admin`, nem `require_admin` — mesma classe dos achados #10/#17

Todos os seis endpoints (`GET`/`PUT`/`DELETE /jira`, `POST /jira/test`, `GET /jira/projects`,
`POST /jira/issues`) dependem só de `get_current_user` (estar logado). Não há chamada a
`require_standard_or_admin` nem a `require_admin` em `backend/app/routers/integrations.py`
inteiro — confirmado por leitura completa do arquivo (231 linhas). Consequência: um usuário
`read_only` pode salvar credenciais reais de Jira na própria conta e criar issues reais no Jira
de destino a partir delas — a única coisa que qualquer usuário autenticado não pode fazer é ver
ou mexer na config de *outro* usuário (`_get_or_none` sempre filtra por
`UserIntegration.user_id == current_user.id`, então não há também nenhum ângulo de
visibilidade de admin — nem admin vê a config de Jira de outro usuário).

Portado como está em `backend-bun/src/routers/integrations.ts` (comentário no topo do arquivo,
mesmo padrão dos achados #10/#17) — decisão de produto para PR separado tocando os dois
backends se for para exigir `require_standard_or_admin` nas mutações.

### 25. `integrations.py::JiraIssueIn.threat_id` é aceito e validado, mas nunca lido — mesma classe do achado #13 (`search.py`'s `limit`)

`JiraIssueIn` declara `threat_id: Optional[int] = None` e o corpo de `create_jira_issue` nunca
referencia `payload.threat_id` — nenhum vínculo é gravado entre a issue criada no Jira e a
threat de origem no diagrama, apesar do campo sugerir essa intenção (provavelmente planejado
para uma feature futura de rastreabilidade threat -> issue, e nunca terminado). Ported como está
em `backend-bun/src/schemas/integration.ts::JiraIssueInSchema` (comentário no campo apontando o
dead code).

## Fase 4 (invitations, email_service)

### 26. `invitations.py::accept_invitation` seta `invitation.user_id = new_user.id` antes do flush do SQLAlchemy — `new_user.id` ainda é `None`, então a coluna fica sempre NULL

Em `accept_invitation`, a sequência é `db.add(new_user)` seguida de
`invitation.user_id = new_user.id` e só depois `db.commit()`. Como `new_user` foi apenas
adicionado à sessão (não houve `flush`/`commit` ainda), `new_user.id` continua `None` no
momento da atribuição — então `invitations.user_id` é gravado como `NULL`, nunca o id real do
usuário criado. Confirmado ao vivo contra `:8001`: aceitando um convite via
`POST /api/invitations/{token}/accept` e checando a linha depois
(`select user_id from invitations where id = ...`), `user_id` fica `NULL` mesmo com
`is_accepted = true` e `accepted_at` preenchido corretamente.

Não tem efeito observável via API: nem `InvitationResponse` nem `InvitationDetail`
(`backend/app/schemas/invitation.py`) expõem `user_id`, então nenhum cliente HTTP percebe a
diferença — é um bug silencioso só visível inspecionando a tabela diretamente (útil só para
quem quisesse, por exemplo, fazer `JOIN` de convite -> usuário criado via essa coluna, o que
hoje não é possível). Por isso, e pela regra 6 do plano, portado bug-por-bug em
`backend-bun/src/routers/invitations.ts::POST /:token/accept`: o `tx.invitations.update(...)`
que marca `is_accepted`/`accepted_at` deliberadamente NÃO inclui `user_id`, mesmo o Prisma já
tendo o id do usuário recém-criado disponível ali (ao contrário do SQLAlchemy, o
`tx.users.create()` do Prisma já retorna o id real — "corrigir" seria trivial, mas divergiria
do comportamento real do Python). Coberto por
`backend-bun/tests/unit/invitations.test.ts` ("creates the user, marks the invitation
accepted, sends the welcome email, and returns the User shape", que afirma
`updated.user_id` ser `null` após aceitar).

### 27. `invitations.py`: os `try/except` ao redor de `EmailService.send_*` — incluindo o que produziria 500 em `resend_invitation` — são código morto, porque `EmailService` nunca deixa uma exceção escapar

Os três métodos estáticos de `email_service.py` (`send_invitation_email`,
`send_invitation_reminder_email`, `send_welcome_email`) envolvem tudo — carregar o template
Jinja, renderizar, e a própria chamada SMTP dentro de `_send_email` — em um único
`try/except Exception` que sempre resolve para `bool` (`True`/`False`), nunca relança. Ou
seja, os `try/except` que os três endpoints de `invitations.py` colocam ao redor dessas
chamadas (`create_invitation`, `accept_invitation`, e principalmente `resend_invitation`, que
tem `except Exception: raise HTTPException(500, ...)`) nunca observam uma exceção de verdade
partindo do envio de e-mail — são defensivos, mas inalcançáveis na prática.

Confirmado ao vivo: com `SMTP_HOST`/credenciais de dev não configuradas para um servidor real
(`smtp_username`/`smtp_password` vazios no banco), `POST /api/invitations/{id}/resend` contra
`:8001` devolveu `200`, não `500` — exatamente o comportamento esperado se o `except` for
mesmo inalcançável. Portado como está: `backend-bun/src/services/email.ts` replica o mesmo
"nunca lança" (cada `send*` retorna `Promise<boolean>`, nunca rejeita por falha de SMTP/template)
e `backend-bun/src/routers/invitations.ts` mantém os três `try/catch` (incluindo o `throw new
HttpError(500, ...)` em `resend`) só por fidelidade de linha-a-linha — não são exercitáveis via
API pública, o que `backend-bun/tests/unit/invitations.test.ts` documenta explicitamente
("still returns 200 even when the email transport rejects (never fails the request in
practice)", tanto em `create` quanto em `resend`).

## Fase 5 (product_downloads, utils/diagram_svg)

### 28. `product_downloads.py::_docx_report` chama `doc.add_paragraph(text).italic = True`, mas isso é um no-op — `Paragraph` do `python-docx` não tem esse atributo

Duas chamadas no arquivo (`doc.add_paragraph(product.description).italic = True` e
`doc.add_paragraph(f"Version: {d.current_version}").italic = True`) atribuem `.italic` direto no
objeto `Paragraph` retornado por `add_paragraph`. `Paragraph` não define esse atributo em
`python-docx` (itálico é propriedade de `Run.font.italic`, não do parágrafo) — Python permite a
atribuição mesmo assim porque `Paragraph` não usa `__slots__`, então isso só cria um atributo
dinâmico solto no objeto, sem nenhum efeito no XML gerado. Confirmado inspecionando o
`report.docx` real baixado do backend Python (`unzip -p report.docx word/document.xml`): não há
`<w:i/>` em volta de nenhum dos dois trechos de texto. Portado como está em
`backend-bun/src/services/product-export-docx.ts` — nenhum dos dois parágrafos recebe itálico
(mesmo resultado renderizado que o Python real produz, não o que o autor provavelmente pretendia).

### 29. `product_downloads.py`: tratamento de `category`/`description` nulos difere por formato de exportação — CSV vira célula vazia, HTML vira "—", Markdown/DOCX viram o literal `"None"`

`threats`/`mitigations` têm `category`/`description` anuláveis no banco. `_threats_mitigations_rows`
mantém o valor como veio (`dt.threat.category`, possivelmente `None`) sem normalizar. A partir
daí cada formato trata esse `None` de um jeito diferente, sem nenhuma unificação:
- CSV (`_threats_csv`): o `csv.DictWriter` do stdlib escreve `None` como célula vazia.
- HTML (`_html_report`): a função local `esc()` trata `None` (e `""`) como em-dash `"—"`.
- Markdown (`_markdown_report`): interpolação direta em f-string — `f"| ... | {t['category']} | ..."`
  imprime o texto literal `None` quando o valor é `None` (só `severity`/`risk_score` têm fallback
  explícito para `"—"` nesse arquivo; `category` não tem).
- DOCX (`_docx_report`): `cells[3].text = str(t.get("category", ""))` — `str(None)` também produz
  o literal `"None"`.

Isso é inconsistente entre si (mesma coluna "Category", quatro comportamentos diferentes conforme
o formato) mas é o comportamento real do Python, não um artefato de porte. Replicado peça por
peça em `backend-bun/src/services/product-export.ts` (`ThreatExportRow.category`/`description`
ficam `string | null`, sem normalizar cedo demais) e `product-export-docx.ts` (`pyStr()` para os
dois pontos onde o Python faz `str()` explícito). Não exercitado pelos testes automatizados
(threats/mitigations seedados sempre têm `category`/`description` preenchidos), mas a lógica
está implementada corretamente para o caso de uma ameaça/mitigação customizada com esses campos
nulos.

### 30. `diagram_svg.py`: coordenadas resultantes de divisão (`/`) em Python imprimem sufixo `.0` quando o valor é inteiro; em JS/TS o mesmo número imprime sem sufixo

Toda coordenada calculada com uma divisão explícita (`w / 2`, `h / 2`, o cálculo de comprimento de
aresta via `sqrt`/normalização, etc.) vira um `float` em Python, e o f-string a formata via
`repr()`, que sempre inclui `.0` para um float de valor inteiro (`cx="88.0"`, `x2="340.0"`).
Coordenadas que só passam por soma/subtração de inteiros (ex.: `x`/`y`/`width`/`height` crus de
um retângulo não rotacionado) permanecem `int` e imprimem sem `.0` (`x="640"`). JavaScript/TypeScript
não distingue `int`/`float` — todo número é um `double` — então `String(88)` e `String(88.0)`
produzem o mesmo `"88"`, sem como recuperar essa distinção de tipo de origem sem rastrear
manualmente, em cada operação aritmética do arquivo, se ela "deveria" ser float em Python.
Verificado ao vivo comparando `GET /api/products/{id}/download/report` dos dois backends para o
mesmo `diagram_data`: os valores numéricos são idênticos em todas as casas decimais (a matemática
está correta), a única diferença byte-a-byte é esse sufixo `.0` cosmético em coordenadas que
calham de dar um número inteiro. Não corrigido — o SVG resultante renderiza de forma idêntica em
qualquer navegador (`88` e `88.0` são o mesmo valor de atributo), então não há impacto funcional;
documentado aqui em vez de perseguir paridade de string byte-a-byte num caso que não muda o
resultado visual. `backend-bun/src/utils/diagram-svg.ts` fica com essa lacuna conhecida.

### 31. `product_downloads.py`: todos os 7 endpoints usam só `can_access_product` — nenhum exige `can_edit_product`

Verificado lendo `_load_product` (o único ponto de controle de acesso do arquivo, usado por
`download_diagrams`, `download_threats_mitigations`, `download_report`, `download_bundle`,
`download_report_markdown`, `download_report_docx` e `security_status`): todos são somente
leitura, sem checagem de edição em nenhum lugar do arquivo. Confirma a suposição do plano de
porte em vez de assumida — `backend-bun/src/routers/product-downloads.ts` importa só
`canAccessProduct`/`PermissionDenied` de `auth/permissions.ts`, nunca `canEditProduct`.

### 32. Confirmação cruzada do achado #23 pelo lado OIDC/LDAP: o bug de padding de `auth/secrets.ts` afetaria exatamente `oidc_providers`/`ldap_providers`, e já estava corrigido quando cheguei

Ao portar `routers/oidc_providers.py`/`routers/ldap_providers.py`/`routers/scim_tokens.py`
(admin CRUD apenas — o fluxo real de login OIDC/LDAP fica fora de escopo, ver notas de escopo
em `backend-bun/src/routers/oidc-providers.ts`/`ldap-providers.ts`), `backend-bun/src/auth/secrets.ts`
não existia ainda no início desta tarefa (`find backend-bun/src -iname "*secret*"` não retornou
nada), então criei o módulo eu mesmo — Fernet compatível com `cryptography.fernet.Fernet`,
chave = SHA-256(`SECRET_KEY`), exatamente o esquema de `app/auth/secrets.py`. Verifiquei o
round-trip ao vivo criando um `OIDCProviderConfig`/`LDAPProviderConfig` real via o backend
Python (`POST /api/sso/providers`, `POST /api/ldap/providers`) e descriptografando o
`client_secret_encrypted`/`bind_password_encrypted` gravado no Postgres compartilhado com a
minha porta em TypeScript — bateu nos dois casos (`s3cr3t-value-xyz` e `bindpass-xyz`).

Enquanto eu trabalhava, o agente do achado #22/#23 (integrações Jira) encontrou e corrigiu, no
mesmo arquivo `auth/secrets.ts`, o bug de padding de base64url ausente na codificação
(`Buffer#toString("base64url")` do Node não adiciona o `=` de padding que
`base64.urlsafe_b64encode` do Python sempre adiciona) — sem esse fix, todo `client_secret`/
`bind_password` gravado pela porta Bun destes routers ficaria ilegível pelo backend Python
antigo durante o período de migração com os dois backends ativos (exatamente o cenário citado
no achado #23). Re-testei depois do fix: `encryptSecret(...)` agora sempre produz string de
comprimento múltiplo de 4, e a suíte de contrato
(`backend-bun/tests/unit/oidc-ldap-scim-config.test.ts`) cobre o round-trip
Bun-cifra/Bun-decifra para os dois campos. Não recobri o round-trip Bun-cifra/Python-decifra
especificamente para OIDC/LDAP (já coberto para o esquema SHA-256 em geral pelo achado #23), mas
o mecanismo é o mesmo módulo, então a correção se aplica igualmente aqui. Sem conflito entre os
dois agentes — mesmo arquivo, dois usos (OIDC/LDAP vs. verificação cruzada), sem sobrescrita.

### 33. `ldap_providers.py::test_provider` (`POST /ldap/providers/{id}/test`) — dependência `services/ldap.ts` chegou no meio do porte deste router; comecei com um placeholder 501, terminei com a chamada real

O endpoint depende de `test_ldap_connection` em `backend/app/services/ldap_auth.py`, que abre
uma conexão LDAP de verdade (bind de serviço + busca `BASE` no `user_base_dn`). Esta tarefa
excluiu explicitamente o fluxo de bind-and-authenticate de `ldap_auth.py` (login real, dono da
mesma conexão), então comecei portando só a rota/checagem de admin/404 deste endpoint com um
`501` deliberado no lugar da sonda de conexão. No meio do trabalho, a sessão coordenadora (ou
outro agente) publicou `backend-bun/src/services/ldap.ts` — porte de `ldap_auth.py` para
`ldapts`, incluindo `testLdapConnection(provider)`/`LDAPUnavailableError` com a mesma forma da
função Python — então troquei o `501` pela chamada real antes de terminar esta tarefa:
`backend-bun/src/routers/ldap-providers.ts::POST /:providerId/test` agora chama
`testLdapConnection`, devolve `200 {"success":true,"message":"LDAP bind and user base query
succeeded"}` no sucesso e `400 {"detail":"..."}` quando `testLdapConnection` lança
`LDAPUnavailableError` — igual ao Python. Testado ao vivo contra um provider fictício
(`host: "ldap.example.com"`, que não resolve/aceita conexão neste ambiente): devolve `400` com
`"Could not bind to the configured LDAP directory"`, coberto em
`tests/unit/oidc-ldap-scim-config.test.ts` ("test connection on existing (unreachable)
provider -> 400 LDAPUnavailableError"). Não testado contra um diretório LDAP real íntegro (nem
o Python nem o Bun têm um LDAP de teste rodando neste ambiente) — só o caminho de erro foi
verificado ao vivo; o caminho de sucesso depende inteiramente da correção de
`services/ldap.ts`, que é de outro agente/sessão e está fora do escopo desta tarefa para
auditar linha a linha.

## Fase 10 (WebSocket de colaboração)

### 34. `hono/bun`'s `createWSContext` cria um `WSContext` novo a cada evento — comparar por identidade (`===`) entre `onOpen`/`onMessage`/`onClose` nunca casa — CORRIGIDO

`node_modules/hono/dist/adapter/bun/websocket.js` chama `createWSContext(ws)` de novo em
cada evento (`open`, `message`, `close`), então o `WSContext` recebido em `onClose` é um
objeto **diferente** do `WSContext` guardado em `onOpen`, mesmo representando a mesma
conexão. `backend-bun/src/routers/collaboration.ts` guardava `entry.ws === ws` para achar
e remover a entrada da sala no desconecte, e para excluir o remetente do broadcast — as
duas comparações nunca batiam.

Achado ao vivo pelo próprio teste: `tests/unit/collaboration.test.ts::"disconnect
broadcasts user_left"` travava esperando uma mensagem que o servidor nunca mandava,
porque `manager.disconnect()` não encontrava a entrada (comparação por identidade falhando
em silêncio) e portanto nunca chamava `broadcast()`. As outras 6 baterias do mesmo arquivo
passavam porque não dependiam de `excludeWs`/`disconnect` funcionarem corretamente no
sentido que o teste checava (o `excludeWs` quebrado também significava que cada cliente
estava recebendo eco da própria mensagem — mascarado nos outros testes porque eles só
verificavam se o *outro* cliente recebia a mensagem esperada, não se o remetente ficava
calado).

Corrigido guardando `WSContext.raw` (o socket bruto do Bun, que **é** o mesmo objeto em
todo evento) como chave de identidade em vez do `WSContext` em si. Comentário no código
aponta a causa para não se repetir se outro adapter (Deno, Cloudflare Workers) for usado
no futuro — vale conferir se o mesmo padrão de "wrapper novo a cada evento" se aplica lá
também antes de assumir que `===` funciona.

### 35. WebSocket precisa de servidor real escutando — o padrão `app.fetch()` in-process dos outros testes não serve para upgrade de conexão

Todos os testes HTTP anteriores chamam `app.request(...)`/`app.fetch(...)` direto, sem
subir um servidor de verdade. WebSocket exige um socket TCP real para o handshake de
upgrade — `tests/unit/collaboration.test.ts` precisou fazer `Bun.serve({ fetch: app.fetch,
websocket })` numa porta de teste (`18811`) e conectar `WebSocket` de verdade contra ela,
única suíte do porte que faz isso. Documentado aqui para quem for portar outro endpoint de
WebSocket/streaming no futuro (nenhum outro existe no SalvaThreat hoje, mas o SSE do chat
de IA — Fase 8 do plano — também não passa por `Response` simples, então é candidato ao
mesmo padrão).

## Fase 8 (IA — ai_config, agente Pi)

### 36. Verificação da integração com o SDK Pi feita contra um LM Studio real, não um servidor falso

A pedido explícito do usuário durante a sessão ("sem fake vc deve usar o harness" / "use
os agent scalavel dele"): a integração `ai_config`/`ai/pi-runtime.ts` com o
`@earendil-works/pi-coding-agent` foi verificada contra o servidor LM Studio de verdade
já rodando nesta máquina (`http://localhost:1234/v1`, mesmo endereço que
`Harness/backend/.env` usa via `PI_PROVIDER=lmstudio`), não um duplo sintético. O módulo
`backend-bun/src/ai/local-provider.ts` é um porte quase literal de
`Harness/backend/src/lib/chat/local.ts` (descoberta de catálogo via `GET /v1/models`,
nunca fixo no código, mais a rota de medição de contexto específica do LM Studio,
`/api/v0/models`) — a mesma peça que o Harness já tem em produção para a família de
provedor "local", reaproveitada em vez de reescrita do zero.

Rodada real e ponta a ponta durante o porte: `resolveRuntimeAndModel` descobriu o
catálogo real (8 modelos anunciados, incluindo `qwenseek-3.8-27b-cyberlite`, o mesmo que
o `.env` do Harness usa), mediu o contexto carregado (32768 de 262144 tokens), registrou
o provider customizado no `ModelRuntime`, e `runtime.completeSimple` recebeu uma resposta
de verdade do modelo real (com bloco de `thinking` incluso, já que o modelo carregado
raciocina antes de responder). `tests/unit/ai-config.test.ts` roda esse mesmo caminho
contra o servidor real quando ele está no ar, e pula (não falha) a verificação se não
estiver — não finge que um mock prova algo sobre a integração real.

O caminho `openai`/`anthropic` (catálogo embutido do SDK) não foi verificado contra uma
credencial real desses provedores nesta sessão (nenhuma disponível neste ambiente) —
lacuna documentada no comentário do próprio `pi-runtime.ts`, não escondida.

### 37. `ai/agent.py::propose_custom_threat`: sem likelihood/impact, `severity` cai para `"critical"` em vez de `None` — PORTADO COMO ESTÁ

Todo outro tipo de proposta que calcula `risk_score`/`severity` a partir de likelihood e
impact devolve `severity = None` quando um dos dois está ausente (mesmo padrão em
`propose_threat`, `propose_threats_batch`, `risk_service.calculate_risk`). Só
`propose_custom_threat` tem um `if/else` em que o `else` (likelihood ou impact ausente)
atribui `severity = "critical"` — provavelmente um bug de copiar-e-colar do bloco de
`propose_threat`, onde o `else` correto seria deixar `None`. Efeito prático: toda sugestão
de ameaça custom sem pontuação de risco explícita chega marcada como "critical" na tela de
revisão, mesmo que o modelo não tenha dito nada sobre severidade.

Portado byte a byte em `backend-bun/src/ai/tools.ts::proposeCustomThreat` (comentário no
código aponta o bug), sem corrigir — regra 6 do plano.

### 38. Integração real do agente com ferramentas via SDK Pi, ponta a ponta, contra o LM Studio local

Ao contrário da Fase 8 original do plano (que previa `AgentSession` do SDK Pi, pensado
para sessão de agente de codificação persistida em disco), o porte usa as primitivas de
mais baixo nível do `@earendil-works/pi-ai` (`ModelRuntime.complete()`, `Context`,
`Tool`, `ToolResultMessage`) para implementar o loop de chamada de ferramentas à mão, em
`backend-bun/src/ai/agent.ts`. Motivo: `AgentSession` é construído em torno de uma sessão
de agente de codificação resumível em disco (skills, extensions, persistência via
`SessionManager`) que o modelo do SalvaThreat — uma conversa por requisição, apoiada no
Postgres, sem estado em disco — não precisa nem quer. Confirmado também que
`agent.run()` do pydantic-ai (Python) já é uma chamada bloqueante única por trás dos
panos — o "streaming" que o cliente vê em `stream_chat` é o texto completo fatiado em
deltas falsos depois do fato, não streaming real de token; o porte replica exatamente
esse comportamento em vez de tentar (desnecessariamente) streaming real via
`ModelRuntime.stream()`.

Verificado ao vivo, ponta a ponta, contra o LM Studio real (mesmo servidor do achado #36):
uma mensagem diretiva ("Call the get_available_frameworks tool right now, then just say
DONE.") fez o modelo real chamar a ferramenta `get_available_frameworks`, o resultado
real do banco (frameworks seedados) voltou para o modelo, e o modelo respondeu "DONE"
como instruído — sequência de eventos SSE idêntica ao contrato do Python
(`tool_call`/`delta`/`done`), mensagem persistida em `ai_messages`. Também verificado
`classify-elements` retornando classificações reais (não heurística de fallback) para
elementos de exemplo. Ver `backend-bun/tests/unit/ai-conversations.test.ts`.

### 39.

Porte do login OIDC via redirect (`routers/auth.py`'s `/oidc/providers`, `/oidc/{name}/login`,
`/oidc/{name}/callback`) para `backend-bun/src/routers/auth.ts`. Python usa Authlib
(`OAuth().register()` + `authorize_redirect()`/`authorize_access_token()`) com o `state`/`nonce`
guardados na `SessionMiddleware` do Starlette (um único cookie assinado com `SECRET_KEY`,
adicionado em `main.py` só por causa do OIDC). Como esse cookie nunca atravessa backends
nem sobrevive além de uma única ida-e-volta de login, não há necessidade de paridade
byte-a-byte do formato do cookie — só das mesmas propriedades de segurança (assinado,
httpOnly, same-site=lax, secure fora de DEBUG). Porte usa a API funcional do
`openid-client@6` (`discovery`, `buildAuthorizationUrl`, `authorizationCodeGrant`,
`randomState`/`randomNonce`, `fetchUserInfo`) e um cookie assinado próprio
(`hono/cookie`'s `setSignedCookie`/`getSignedCookie`) guardando `{state, nonce, provider}`
como JSON, escopado a `path: /api/auth/oidc`, `maxAge: 300`.

Descoberta durante a verificação: `settings.debug` (== `DEBUG=true` em dev) também
controla se `client.allowInsecureRequests` é habilitado no `discovery()`/todas as
chamadas subsequentes da `Configuration` — necessário porque o Keycloak de
desenvolvimento roda em `http://`, não `https://`, e o `openid-client` v6 recusa por
padrão qualquer endpoint que não seja https. Isso espelha a mesma lógica condicional
que o Python já usa para o `https_only` do cookie de sessão (`not settings.debug`),
então não é uma nova bifurcação de comportamento — é a mesma regra aplicada a um
segundo lugar que precisa dela.

Verificado ao vivo, ponta a ponta, contra um Keycloak real (realm "salvathreat", ver
`docs/scim-keycloak.md`), não um mock: subiu o container via
`docker run ... quay.io/keycloak/keycloak:25.0 start-dev --import-realm` (porta 8180 no
host — a 8080 padrão do `docker-compose.dev.yml` já estava ocupada por um container
não relacionado desta máquina, `aspm-gateway-1`; isso é só uma particularidade local,
não uma mudança no compose do projeto). O client OIDC "salvathreat" do realm tem
`redirectUris` fixo em `http://localhost:8000/api/auth/oidc/keycloak/callback` — ou
seja, o nome do provider TEM que ser exatamente "keycloak" e o backend TEM que estar
escutando na porta 8000 (o padrão de `PORT` em `src/main.ts`), senão o próprio Keycloak
rejeita com "Invalid parameter: redirect_uri" antes até de mostrar o formulário de
login (descoberto ao vivo tentando com um nome de provider diferente,
"debug-keycloak", durante a escrita do teste automatizado).

Fluxo completo dirigido via HTTP real (script manual e depois
`backend-bun/tests/unit/oidc-login.test.ts`): `GET /oidc/keycloak/login` (redirect real
pro Keycloak) → submissão real de credenciais no formulário de login do Keycloak
(usuário de teste `alice@salvathreat.dev` / `test123`) → `GET
/oidc/keycloak/callback` com o `code` real emitido pelo Keycloak → troca de token real
(`authorizationCodeGrant`) → claims do `id_token` real → upsert do usuário → JWT emitido
→ `GET /api/auth/me` com esse JWT retornando o usuário real recém-criado. Também
verificado: provider desconhecido → 404 com a mesma mensagem do Python; callback sem
cookie de state prévio → redirect `?error=mismatching_state` (em vez do 500 que uma
implementação ingênua produziria); segundo login do mesmo e-mail reaproveita o mesmo
usuário (upsert idempotente, mesmo `id`).

### 40.

Porte do servidor MCP inteiro (`backend/app/mcp/server.py`, `tools.py`, `oauth_provider.py`,
`context.py`, `db_session_middleware.py` + `backend/app/routers/mcp_oauth_ui.py`) para
`backend-bun/src/mcp/{server,tools,oauth-provider,oauth-router,oauth-ui}.ts` — a última peça
para fechar 175/175. Usa `@modelcontextprotocol/sdk@1.30.0` (a SDK oficial em TypeScript), não
uma reimplementação do protocolo MCP.

Decisão arquitetural — tools chamando REST em vez de lógica duplicada: Python chama a função
de cada router Python DIRETAMENTE (`products_router.create_product(current_user=..., db=...)`),
reaproveitando RBAC/validação/audit sem HTTP de verdade no meio. Em Hono isso não existe: um
handler de router é um closure `(c: Context) => ...` amarrado a um request, não uma função
solta chamável. A alternativa adotada foi cada uma das 29 tools do MCP montar um JWT interno de
curta duração (`createAccessToken`, o mesmo mecanismo de login) para o usuário autenticado da
chamada MCP e disparar `app.request()` (uma chamada real dentro do processo, sem round-trip de
rede, mas passando pelo `fetch` handler completo do Hono) contra a própria REST API já portada.
Resultado: MESMO middleware `requireAuth`, MESMA RBAC, MESMA validação Zod, MESMO audit logging
que uma chamada REST normal — a mesma garantia que as chamadas diretas de função do Python dão,
só que pelo caminho que os handlers request-scoped do Hono permitem. Contra-argumento
considerado e descartado: duplicar a lógica de negócio dentro de cada tool (sem HTTP no meio)
seria mais "direto" mas duplicaria validação/RBAC já escritos nos routers, com risco real de
divergência ao longo do tempo — rejeitado pela mesma regra de paridade linha-a-linha do resto
deste porte.

Decisão arquitetural — stateless por requisição, não uma instância compartilhada: Python usa
`FastMCP(stateless_http=True)` com UM `mcp_asgi_app` compartilhado entre todas as requisições
(o SDK Python foi desenhado para isso). O SDK TypeScript não tem esse modo — `McpServer.connect()`
tira posse exclusiva de UM transport por vez. Compartilhar uma única instância entre requisições
concorrentes vazaria qual usuário autenticado uma tool call deveria representar entre requests
paralelos. Em vez disso, `src/mcp/server.ts::handleMcpRequest` cria um par novo
`McpServer`+`WebStandardStreamableHTTPServerTransport({sessionIdGenerator: undefined})` a cada
requisição HTTP em `/mcp/`, com as 29 tools fechando sobre o `userId` já resolvido do bearer
token daquela requisição especificamente — mesma garantia de stateless que `stateless_http=True`
documenta, sem o risco de vazamento entre requisições de uma instância única.

Decisão arquitetural — servidor de autorização OAuth 2.1 reimplementado à mão, não usando o
router de auth do SDK: o SDK Python ganha de graça as rotas Starlette `/authorize`, `/token`,
`/register`, `/revoke` e os dois documentos `.well-known` a partir de
`FastMCP(auth_server_provider=..., auth=AuthSettings(...))`. O SDK TypeScript expõe essa mesma
conveniência (`server/auth/router.js`) mas construída em cima do Express (req/res do Node), não
da API Fetch padrão que o Hono usa — incompatível sem um adaptador. `oauth-router.ts` reimplementa
diretamente contra `Request`/`Response` do Hono o que os handlers Python fazem
(`authorize.py`/`token.py`/`register.py`/`revoke.py`/`metadata.py`, lidos par a par do pacote
`mcp` instalado localmente): validação de PKCE S256 obrigatório, checagem de redirect_uri
registrado, autenticação de cliente (`client_secret_basic`/`client_secret_post`/`none`),
DCR (RFC 7591) com os mesmos defaults (`grant_types=[authorization_code,refresh_token]`,
`response_types=[code]`), e revogação (RFC 7009) tentando access token e depois refresh token
(ou a ordem invertida se `token_type_hint=refresh_token`). Diferente do resto deste porte, esta
peça é julgada por conformidade a RFC + interoperabilidade real com um cliente MCP de verdade,
não por paridade linha-a-linha com o handler Python — é infraestrutura OAuth genérica, não
lógica de domínio do SalvaThreat.

As tabelas Postgres para isso (`mcp_oauth_clients`, `mcp_pending_authorizations`,
`mcp_authorization_codes`, `mcp_access_tokens`, `mcp_refresh_tokens`) já existiam em
`prisma/schema.prisma` desde a introspecção inicial (o Python já as usa) — nenhuma migração nova
foi necessária.

A página de login/consentimento (`src/mcp/oauth-ui.ts`) copia o HTML/CSS do Python verbatim
(mesmos tokens de design usados na página de login do frontend) para não ficar visualmente
destoante no meio do fluxo OAuth. Onde Python guarda o `user_id` logado na sessão genérica do
Starlette (`request.session`), o porte usa um cookie assinado próprio e escopado
(`mcp_oauth_session`, `path=/oauth`) — mesma técnica já usada para o cookie de state/nonce do
login OIDC (achado #39), pela mesma razão: nada mais no app usa uma sessão genérica, então não
compensa portar o mecanismo genérico do Starlette só para isso.

Verificado ao vivo, ponta a ponta, com um cliente MCP REAL (`@modelcontextprotocol/sdk`'s
`Client` + `StreamableHTTPClientTransport`), não simulado: descoberta RFC 8414/9728 → registro
dinâmico de cliente (RFC 7591) → `/authorize` com PKCE real → login real na página HTML própria
com um usuário real do Postgres → aprovação de consentimento → troca de código real por token em
`/token` → conexão MCP real listando as 29 tools → `create_product` real gravando uma linha real
em `products` (conferido depois via `psql` direto) → `list_products` real devolvendo essa linha
→ chamada de erro (`get_product` com id inexistente) voltando como `isError: true` em vez de
derrubar a conexão → revogação real em `/revoke` → confirmado que o token revogado passa a
receber 401 imediatamente. Também verificado o fallback de token legado: um JWT normal (não
emitido pelo fluxo OAuth deste MCP) autentica `/mcp/` do mesmo jeito, replicando
`load_access_token`'s fallback para `resolve_user_from_bearer`. Ver
`backend-bun/tests/unit/mcp.test.ts` (usa um `Bun.serve()` real na porta 18822, pela mesma razão
de `collaboration.test.ts`: o transport do cliente MCP faz `fetch()` de verdade, não dá para
usar `app.request()` em memória para essa perna).
