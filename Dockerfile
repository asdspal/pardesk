FROM node:24-bookworm-slim AS build
WORKDIR /app
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ \
  && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run lint && npm test

FROM node:24-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/node_modules ./node_modules
COPY package.json package-lock.json ./
COPY src ./src
COPY public ./public
COPY 2_system_design/config ./2_system_design/config
COPY 2_system_design/migrations ./2_system_design/migrations
COPY 2_system_design/schema.sql ./2_system_design/schema.sql
EXPOSE 3000
CMD ["node", "src/server.js"]
