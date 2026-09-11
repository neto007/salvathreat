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

### 12. Testes que apagam produto/diagrama direto não bastam: `diagrams -> products`, `models`/`diagram_threats`/`diagram_mitigations` -> `diagrams` são `NoAction`, não cascade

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

### 13. `products.py`/`diagrams.py`: mesma inconsistência `role`/`effective_role` do achado #2 também em `diagrams.py::list_diagrams`

`list_diagrams` (backend/app/routers/diagrams.py) tem exatamente o mesmo padrão do
achado #2: `current_user.role != UserRole.ADMIN.value` em vez de `effective_role`,
enquanto `get_diagram`/`create_diagram`/`update_diagram`/`delete_diagram` no mesmo
arquivo usam `can_access_product`/`can_edit_product` (que checam `effective_role`).
Portado como está em `backend-bun/src/routers/diagrams.ts` (mesmo comentário
`NOTE: role, not effectiveRole`). `diagram_threats.py` e `diagram_mitigations.py` têm o
mesmo padrão no filtro de acesso de `list_diagram_threats`/`list_diagram_mitigations` —
também portado como está nos respectivos routers Bun.
