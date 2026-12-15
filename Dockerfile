# CONNECT. en conteneur (VM apps de l'infra INFERI, derrière Traefik).
#   docker build --build-arg BUILD_REVISION=$(git rev-parse --short=12 HEAD) -t connect:<rev> .
# Données (base SQLite, auth.secret) dans /data : volume persistant, propriétaire uid 1000 (node).

FROM node:22.23-bookworm-slim AS build
# better-sqlite3 est compilé si aucun binaire précompilé ne correspond
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund --loglevel=error
COPY . .
ARG BUILD_REVISION=local
RUN BUILD_REVISION=$BUILD_REVISION npm run build && npm prune --omit=dev --no-audit --no-fund --loglevel=error

FROM node:22.23-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3100 DATA_DIR=/data
WORKDIR /app
COPY --from=build /src/package.json /src/package-lock.json ./
COPY --from=build /src/node_modules ./node_modules
COPY --from=build /src/server/dist ./server/dist
COPY --from=build /src/web/dist ./web/dist
RUN install -d -o node -g node -m 700 /data
USER node
EXPOSE 3100
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD node -e "fetch('http://127.0.0.1:3100/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
# Commandes d'administration : docker exec -it connect node server/dist/index.js <commande>
CMD ["node", "server/dist/index.js"]
