# API image for staging / production. Build from the repository root:
#   docker build -f apps/api/Dockerfile -t a1-api .
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/theme/package.json packages/theme/
COPY packages/core/package.json packages/core/
COPY packages/client/package.json packages/client/
COPY apps/api/package.json apps/api/
RUN npm ci --ignore-scripts --workspace=@a1/theme --workspace=@a1/core --workspace=@a1/api
COPY packages/theme packages/theme
COPY packages/core packages/core
COPY apps/api apps/api
RUN npm run build --workspace=@a1/theme --workspace=@a1/core --workspace=@a1/api

FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/package.json /app/package-lock.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages ./packages
COPY --from=build /app/apps/api ./apps/api
EXPOSE 3000
CMD ["node", "apps/api/dist/main.js"]
