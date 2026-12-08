# ChainChat market bots — LOCAL DEMO ONLY (see README.md).
FROM node:24-alpine
WORKDIR /app

# Dependencies first, so this layer is cached between code changes.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY src ./src
USER node
CMD ["node", "src/index.mjs"]
