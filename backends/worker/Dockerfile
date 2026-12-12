FROM node:24-alpine AS base
RUN corepack enable && corepack prepare pnpm@10.24.0 --activate
WORKDIR /app

# Install dependencies
FROM base AS deps
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY backends/api/package.json backends/api/
COPY packages/application/package.json packages/application/
COPY packages/contracts/package.json packages/contracts/
COPY packages/domain/package.json packages/domain/
COPY packages/infrastructure/package.json packages/infrastructure/
COPY packages/validation/package.json packages/validation/
COPY backends/worker/package.json backends/worker/
RUN pnpm install --frozen-lockfile --filter @ecomsaas/worker...

# Build
FROM deps AS build
COPY tsconfig.json turbo.json ./
COPY backends/api/nest-cli.json backends/api/
COPY backends/api/tsconfig.json backends/api/
COPY packages/ packages/
COPY backends/worker/ backends/worker/
RUN pnpm --filter @ecomsaas/worker... build

# Production image for Portainer stack.
FROM base AS runner
ENV NODE_ENV=production

COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages/ ./packages/
COPY --from=build /app/backends/worker/node_modules ./backends/worker/node_modules
COPY --from=build /app/backends/worker/dist ./backends/worker/dist
COPY --from=build /app/backends/worker/package.json ./backends/worker/

WORKDIR /app/backends/worker
USER node
CMD ["node", "dist/main.js"]
