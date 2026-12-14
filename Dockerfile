# Two stages on purpose: the web bundle needs devDependencies (vite, react plugin),
# the runtime needs almost nothing. Keeping them apart makes the image smaller and the
# production install reproducible from the lockfile.
# `node:22-slim`, not a pinned 22.12: `node:sqlite` only became available without the
# `--experimental-sqlite` flag from 22.13 onwards. On 22.12 the server dies at boot with
# ERR_UNKNOWN_BUILTIN_MODULE.
FROM node:22-slim AS build

WORKDIR /app
COPY package.json package-lock.json tsconfig.json ./
COPY packages ./packages
COPY apps ./apps
RUN npm ci --no-audit --no-fund
# `apps/web/tsconfig.json` extends the root one, so it has to be in the context.
RUN npx vite build --config apps/web/vite.config.ts

FROM node:22-slim AS runtime

WORKDIR /app
ENV NODE_ENV=production
ENV PORT=8787
# A container must listen on all interfaces to be reachable; the local default is loopback.
ENV HOST=0.0.0.0

COPY package.json package-lock.json ./
COPY packages ./packages
COPY apps ./apps
RUN npm ci --omit=dev --no-audit --no-fund

COPY --from=build /app/apps/web/dist ./apps/web/dist
COPY workspace ./workspace

# Writable state lives on volumes; the server runs as the unprivileged user.
RUN mkdir -p /app/.data /app/workspace && chown -R node:node /app
USER node

# The server runs TypeScript directly (--experimental-strip-types), so there is no server build.
EXPOSE 8787
VOLUME ["/app/.data", "/app/workspace"]
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "--experimental-strip-types", "--no-warnings", "apps/server/src/main.ts"]
