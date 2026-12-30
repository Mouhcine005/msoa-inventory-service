FROM node:24-bookworm-slim
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

ENV NODE_ENV=production
COPY backend/shared/ backend/shared/
COPY backend/infrastructure/registration.mjs backend/infrastructure/registration.mjs
COPY backend/seed/products.json backend/seed/products.json
COPY backend/communication/inventory-rpc.mjs backend/communication/inventory-rpc.mjs
COPY backend/communication/outbox.mjs backend/communication/outbox.mjs
COPY contracts/inventory.proto contracts/inventory.proto
COPY backend/services/inventory/ backend/services/inventory/
COPY backend/database/ backend/database/
COPY backend/security/ backend/security/
COPY scripts/load.mjs scripts/load.mjs
COPY backend/migration/ backend/migration/

RUN mkdir -p /data && chown node:node /data
ENV HOST=0.0.0.0 DATA_DIR=/data
USER node
EXPOSE 8083 50051
CMD ["node", "backend/services/inventory/index.mjs"]
