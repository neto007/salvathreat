#!/bin/sh
set -e

bunx prisma migrate deploy

# Catalog additions made after the original (unseeded) base catalog —
# new predefined threats/mitigations plus a new framework and their links
# to existing component templates — aren't part of any migration either.
# Idempotent create-if-missing (matched by name, not id) — safe to run on
# every boot, including against a DB that already has them.
bun run scripts/apply-catalog-expansion.ts prisma/seed-data/catalog-expansion.json

# The pt-BR catalog translations (threats/mitigations/component_templates)
# aren't part of the schema, so `migrate deploy` alone leaves a fresh
# database's name_pt/description_pt columns empty. Re-applying is a cheap
# (<1s), idempotent UPDATE-by-id against the committed translation data —
# safe to run on every boot, including against an already-translated DB.
bun run scripts/apply-catalog-translations.ts prisma/seed-data/catalog-translations-pt.json

exec bun run src/main.ts
