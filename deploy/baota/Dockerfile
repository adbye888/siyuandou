FROM node:22-alpine AS builder
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@latest --activate
COPY . .
RUN pnpm install --frozen-lockfile || pnpm install
RUN pnpm build:shared && pnpm build:ext && pnpm build:cloud-admin && pnpm build:cloud-server

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3900
ENV CLOUD_DATA_DIR=/app/cloud-data

COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/pnpm-workspace.yaml ./pnpm-workspace.yaml
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages/shared ./packages/shared
COPY --from=builder /app/apps/cloud-server ./apps/cloud-server
COPY --from=builder /app/apps/cloud-admin/dist ./apps/cloud-admin/dist
COPY --from=builder /app/apps/extension/dist ./apps/extension/dist

EXPOSE 3900
VOLUME ["/app/cloud-data"]
CMD ["node", "apps/cloud-server/dist/index.js"]
