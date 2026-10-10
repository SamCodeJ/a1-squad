# Dashboard image. Build from the repository root:
#   docker build -f apps/dashboard/Dockerfile -t a1-web .
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/theme/package.json packages/theme/
COPY packages/core/package.json packages/core/
COPY packages/client/package.json packages/client/
COPY apps/dashboard/package.json apps/dashboard/
RUN npm ci --ignore-scripts --workspace=@a1/theme --workspace=@a1/core --workspace=@a1/client --workspace=@a1/dashboard
COPY packages packages
COPY apps/dashboard apps/dashboard
WORKDIR /app/apps/dashboard
RUN npm run build

FROM node:22-bookworm-slim
WORKDIR /app/apps/dashboard
ENV NODE_ENV=production
COPY --from=build /app /app
EXPOSE 3001
CMD ["npx", "next", "start", "-p", "3001"]
