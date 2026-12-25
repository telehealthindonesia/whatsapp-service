# Stage 1: Build TypeScript
FROM node:22-slim AS builder

WORKDIR /app

COPY package*.json tsconfig.json ./
RUN npm ci --include=optional

COPY src ./src
RUN npm run build

# Stage 2: Production Runner
FROM node:22-slim AS runner

WORKDIR /app

ENV NODE_ENV=production

COPY package*.json ./
RUN npm ci --omit=dev

COPY --from=builder /app/dist ./dist
COPY src/public ./src/public
COPY src/public ./dist/public

# Direktori sesi dan upload dengan hak milik non-root user (node)
RUN mkdir -p /app/sessions /app/uploads && chown -R node:node /app

USER node

EXPOSE 3500

CMD ["node", "dist/server.js"]
