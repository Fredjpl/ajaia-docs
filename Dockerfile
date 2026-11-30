FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY public ./public
ENV PORT=3000 DB_PATH=/app/data/app.db
EXPOSE 3000
CMD ["node", "src/server.js"]
