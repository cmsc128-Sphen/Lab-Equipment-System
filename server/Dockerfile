FROM node:22-bookworm-slim

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=8000

WORKDIR /app

COPY server/package.json server/package-lock.json ./

RUN npm ci --omit=dev && npm cache clean --force

COPY --chown=node:node server/ .

USER node

EXPOSE 8000

CMD ["node", "index.js"]
