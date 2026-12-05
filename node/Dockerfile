FROM node:24-slim
WORKDIR /journal
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY --chown=node:node src/ src/
USER node
CMD ["node", "src/main.js"]
