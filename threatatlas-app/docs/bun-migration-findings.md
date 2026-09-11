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
