# ===== Stage 1: Build =====
# Full Node image for installing dependencies
FROM node:26-slim AS builder

WORKDIR /app

# better-sqlite3 ab v13 wird aus dem Quellcode gebaut (keine Prebuilds mehr)
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ \
 && rm -rf /var/lib/apt/lists/*

COPY package*.json ./
RUN npm ci --omit=dev

# ===== Stage 2: Runtime =====
# Distroless: no shell, no package manager, minimal attack surface
FROM gcr.io/distroless/nodejs26-debian13

WORKDIR /app

# Copy only what's needed from the builder
COPY --from=builder /app/node_modules ./node_modules
COPY package.json ./
COPY src/ ./src/
COPY public/ ./public/

# /data is mounted as a volume at runtime
VOLUME ["/data"]

EXPOSE 3000

# Distroless has no shell - CMD must always be in vector form
CMD ["src/server.js"]
