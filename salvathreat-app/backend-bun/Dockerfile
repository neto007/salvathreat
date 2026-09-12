# Mirrors backend/Dockerfile's shape (non-root user, migrations run by the
# entrypoint before the server starts) using the official Bun image.
FROM oven/bun:1.3-slim

WORKDIR /app

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

COPY . .

# Generate the Prisma client against the schema baked into the image.
RUN bunx prisma generate

RUN chmod +x /app/entrypoint.sh

EXPOSE 8000

# `oven/bun:*-slim` already ships a uid-1000 `bun` user — reuse it instead of
# creating another one at the same uid (that step failed with "UID already
# used" the first time this Dockerfile was built).
RUN chown -R bun:bun /app
USER bun

CMD ["/app/entrypoint.sh"]
