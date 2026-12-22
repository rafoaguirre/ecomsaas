# Build from the pinned repository root via scripts/ops/build-clients.sh.
FROM node:24-alpine@sha256:0b019592717d952c939500c73f855a8441f7b6d0b9ad4b4cdcaf086c7de477c4 AS build
WORKDIR /app
ENV HUSKY=0 NEXT_TELEMETRY_DISABLED=1
RUN corepack enable && corepack prepare pnpm@10.24.0 --activate

# Both clients use the same workspace dependencies. Share the dependency
# layer without copying application secrets, server workspaces or host tools.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY clients/storefront/package.json clients/storefront/
COPY clients/vendor/package.json clients/vendor/
COPY packages/api-client/package.json packages/api-client/
COPY packages/domain/package.json packages/domain/
COPY packages/contracts/package.json packages/contracts/
COPY packages/ui/package.json packages/ui/
RUN pnpm install --frozen-lockfile
COPY tsconfig.json ./
COPY packages/api-client/ packages/api-client/
COPY packages/domain/ packages/domain/
COPY packages/contracts/ packages/contracts/
COPY packages/ui/ packages/ui/
RUN pnpm --filter @ecomsaas/domain build && pnpm --filter @ecomsaas/contracts build && pnpm --filter @ecomsaas/api-client --filter @ecomsaas/ui build

ARG CLIENT
COPY clients/${CLIENT}/ clients/${CLIENT}/
WORKDIR /app/clients/${CLIENT}
# Keep the checkout untouched and trace dependencies from the monorepo root.
RUN mkdir -p public && grep -qx 'export default nextConfig;' next.config.ts && \
    sed -i 's|^export default nextConfig;$|export default { ...nextConfig, output: "standalone", outputFileTracingRoot: "/app" };|' next.config.ts

# Deployment settings enter only at container startup.
RUN --network=none pnpm run build && test -f ".next/standalone/clients/${CLIENT}/server.js"

FROM node:24-alpine@sha256:0b019592717d952c939500c73f855a8441f7b6d0b9ad4b4cdcaf086c7de477c4 AS runner
ARG CLIENT
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0
WORKDIR /app
COPY --from=build --chown=node:node /app/clients/${CLIENT}/.next/standalone/ ./
WORKDIR /app/clients/${CLIENT}
COPY --from=build --chown=node:node /app/clients/${CLIENT}/.next/static/ ./.next/static/
COPY --from=build --chown=node:node /app/clients/${CLIENT}/public/ ./public/
USER node
CMD ["node", "server.js"]
