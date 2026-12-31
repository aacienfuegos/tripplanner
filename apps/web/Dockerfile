# node:26-alpine (Node 26.15.1) del 2026-12-17. Lo actualiza Dependabot (docker).
FROM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS base
# python3/make/g++: solo para las etapas de build (builder y prod-deps).
# better-sqlite3 (import de Diving Log, #169) trae binarios precompilados pero
# npm igualmente invoca node-gyp en el install de este paquete concreto — sin
# esto, npm ci falla. La etapa de ejecución sale de runtime-base, sin toolchain.
RUN apk upgrade --no-cache && apk add --no-cache libc6-compat python3 make g++

# ── Build stage ──────────────────────────────────────────────────────────────
# Build context is the monorepo root (context: . in docker-compose / CI)
FROM base AS builder
RUN npm install -g npm@latest
WORKDIR /app

# Copy workspace manifests first for better layer caching
COPY package.json package-lock.json ./
COPY packages/shared/package.json ./packages/shared/
COPY apps/web/package.json ./apps/web/
# npm 12 no ejecuta el script de instalación de un paquete cuya versión no esté en
# `allowScripts` (package.json raíz), y solo avisa. Con --strict-allow-scripts falla:
# así faltó en la imagen el motor de migraciones de Prisma, que baja ese script.
RUN npm ci --strict-allow-scripts

# Copy source — shared package first, then the web app
COPY packages/shared/ ./packages/shared/
COPY apps/web/ ./apps/web/

WORKDIR /app/apps/web
RUN npx prisma generate
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build

# ── Production deps stage ───────────────────────────────────────────────────
# Separate npm ci --omit=dev so the runtime image doesn't ship devDependencies
# (tsx, vitest, eslint, testing-library, ...) that next start / prisma migrate
# deploy never touch.
FROM base AS prod-deps
RUN npm install -g npm@latest
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/shared/package.json ./packages/shared/
COPY apps/web/package.json ./apps/web/
RUN npm ci --omit=dev --strict-allow-scripts

# ── Runtime stage ────────────────────────────────────────────────────────────
# Sin python3/make/g++: nada compila en ejecución, y python3 arrastra libexpat y
# otros paquetes que el gate de Trivy acaba encontrando con CVE.
FROM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS runtime-base
RUN apk upgrade --no-cache && apk add --no-cache libc6-compat

# WORKDIR inside apps/web so next start, prisma, etc. resolve correctly
FROM runtime-base AS runner
WORKDIR /app/apps/web
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000
ENV HOSTNAME=0.0.0.0

RUN addgroup --system --gid 1001 nodejs && adduser --system --uid 1001 nextjs

# The runner never calls npm/npx (entrypoint.sh invokes prisma/next directly
# from node_modules/.bin) — remove the bundled npm install entirely instead
# of chasing individual CVEs in its internal deps (undici, tar, brace-expansion, ...).
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx

# Hoisted node_modules live at the monorepo root (/app/node_modules).
# Production-only install from prod-deps: prisma.config.ts is TS-loaded via
# jiti (a runtime dep of the "prisma" package itself, not a devDependency) and
# does `import "dotenv/config"` unconditionally — that's why dotenv now lives
# in "dependencies" instead of devDependencies. tsx stays a devDependency: it
# only backs `prisma db seed`, which this image never runs.
COPY --from=prod-deps --chown=nextjs:nodejs /app/node_modules /app/node_modules
# Los addons nativos se instalaron en prod-deps, que tiene más paquetes del
# sistema: si aquí les falta una biblioteca, el build falla antes del push y no
# al arrancar en staging.
RUN node -e "new (require('better-sqlite3'))(':memory:').close(); require('sharp')"
# Sin el motor dentro, `prisma migrate deploy` lo descarga en cada arranque.
RUN /app/node_modules/@prisma/engines/schema-engine-* --version

# The generated Prisma Client (query engine binary included) must match what
# `next build` was compiled against — copy it from the builder instead of
# re-running `prisma generate` against the prod-only install.
COPY --from=builder --chown=nextjs:nodejs /app/node_modules/.prisma /app/node_modules/.prisma

# Shared package (referenced via the @tripplanner/shared symlink in node_modules)
COPY --from=builder --chown=nextjs:nodejs /app/packages /app/packages

# Web app build outputs
COPY --from=builder --chown=nextjs:nodejs /app/apps/web/public ./public
COPY --from=builder --chown=nextjs:nodejs /app/apps/web/.next ./.next
COPY --from=builder --chown=nextjs:nodejs /app/apps/web/package.json ./package.json
# `next start` (no output: "standalone") re-reads next.config.ts from disk on
# every container boot — without this copy, Server Actions silently falls
# back to its default 1MB body limit, ignoring bodySizeLimit: "50mb" below.
COPY --from=builder --chown=nextjs:nodejs /app/apps/web/next.config.ts ./next.config.ts

# Prisma: schema + migrations + config needed by `prisma migrate deploy`
COPY --from=builder --chown=nextjs:nodejs /app/apps/web/prisma ./prisma
COPY --from=builder --chown=nextjs:nodejs /app/apps/web/prisma.config.ts ./prisma.config.ts

# El lector de Diving Log corre como proceso aparte y no va en el bundle de Next. Se prueba
# aquí con un fichero mínimo: si falta algo, no hay imagen.
COPY --from=builder --chown=nextjs:nodejs /app/apps/web/workers ./workers
RUN node workers/check-divinglog-reader.mjs

# Entrypoint is outside WORKDIR to avoid being shadowed by bind mounts
COPY --chown=nextjs:nodejs docker/entrypoint.sh /app/docker/entrypoint.sh
RUN chmod +x /app/docker/entrypoint.sh

USER nextjs
EXPOSE 3000

# En la imagen y no solo en los compose del servidor: sin esto un `docker run`
# no tiene healthcheck ninguno, y `compose up --wait` da por sano al instante
# cualquier contenedor que no lo declare — que es justo lo que pasó al
# desplegar un contenedor que moría durante el arranque.
# En forma exec a propósito: en forma shell las comillas de la expresión pasan
# por /bin/sh antes de llegar a node.
HEALTHCHECK --interval=10s --timeout=5s --start-period=30s --retries=5 \
  CMD ["node", "-e", "fetch('http://localhost:' + (process.env.PORT || 3000) + '/api/health').then(r => process.exit(r.status === 200 ? 0 : 1)).catch(() => process.exit(1))"]

ENTRYPOINT ["/app/docker/entrypoint.sh"]
