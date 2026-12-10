# Build multi-stage: a imagem final só tem o JS compilado e as dependências de produção.
# É esta imagem que vai para o ECR/ECS na fase de cloud.
FROM node:24-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
COPY db ./db
USER node
EXPOSE 3000
CMD ["node", "dist/main.js"]
