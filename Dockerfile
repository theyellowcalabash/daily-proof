FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package*.json .npmrc ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:22-bookworm-slim
# ffmpeg shrinks uploaded videos and removes their location data.
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package*.json .npmrc ./
RUN npm ci --omit=dev && npm cache clean --force
COPY server ./server
COPY shared ./shared
COPY --from=build /app/dist ./dist
ENV NODE_ENV=production PORT=3000 DATA_DIR=/data
EXPOSE 3000
# Hosts often attach storage owned by root, so hand it over and then run without root rights.
CMD ["sh", "-c", "mkdir -p \"$DATA_DIR\" && { [ \"$(stat -c %U \"$DATA_DIR\")\" = node ] || chown -R node:node \"$DATA_DIR\"; } && exec setpriv --reuid=node --regid=node --init-groups node server/index.ts"]
