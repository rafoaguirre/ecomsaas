FROM node:24-alpine AS base
RUN corepack enable && corepack prepare pnpm@10.24.0 --activate
WORKDIR /app

# Install only the workspace dependencies needed to build and run the API.
FROM base AS deps
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY backends/api/package.json backends/api/
COPY packages/application/package.json packages/application/
COPY packages/contracts/package.json packages/contracts/
COPY packages/domain/package.json packages/domain/
COPY packages/infrastructure/package.json packages/infrastructure/
COPY packages/validation/package.json packages/validation/
RUN pnpm install --frozen-lockfile --filter @ecomsaas/api...

# Build the API and its workspace dependencies.
FROM deps AS build
COPY tsconfig.json turbo.json ./
COPY backends/api/nest-cli.json backends/api/
COPY backends/api/tsconfig.json backends/api/
COPY packages/ packages/
COPY backends/api/ backends/api/
RUN pnpm --filter @ecomsaas/api... build

# Minimal runtime image for Cloud Run or other container platforms.
FROM base AS runner
ENV NODE_ENV=production
ENV PORT=3000

COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/packages ./packages
COPY --from=build --chown=node:node /app/backends/api/node_modules ./backends/api/node_modules
COPY --from=build --chown=node:node /app/backends/api/dist ./backends/api/dist
COPY --from=build --chown=node:node /app/backends/api/package.json ./backends/api/

WORKDIR /app/backends/api
USER node
EXPOSE 3000
CMD ["node", "dist/src/main.js"]
