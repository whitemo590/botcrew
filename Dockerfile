# Two stages on purpose: the web bundle needs devDependencies (vite, react plugin),
# the runtime needs almost nothing. Keeping them apart makes the image smaller and the
# production install reproducible from the lockfile.
FROM node:22.12-slim AS build

WORKDIR /app
COPY package.json package-lock.json ./
COPY packages ./packages
COPY apps ./apps
RUN npm ci --no-audit --no-fund
RUN npx vite build --config apps/web/vite.config.ts

FROM node:22.12-slim AS runtime

WORKDIR /app
ENV NODE_ENV=production
ENV PORT=8787

COPY package.json package-lock.json ./
COPY packages ./packages
COPY apps ./apps
RUN npm ci --omit=dev --no-audit --no-fund

COPY --from=build /app/apps/web/dist ./apps/web/dist
COPY workspace ./workspace

# The server runs TypeScript directly (--experimental-strip-types), so there is no server build.
EXPOSE 8787
CMD ["node", "--experimental-strip-types", "--no-warnings", "apps/server/src/main.ts"]
