# DataShadow web UI: the Vite build served by unprivileged nginx, which also
# proxies /v1/ to the API. Build from the repository root:
#   docker build -f web/Dockerfile .

FROM docker.io/library/node:24-alpine AS build
WORKDIR /app/web
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY web/ ./
COPY shared/ ../shared/
# Measured results the Evaluation page shows.
COPY eval/results/ ../eval/results/
# Empty means same origin: the browser calls /v1/... and nginx forwards it.
ARG VITE_API_BASE=
ENV VITE_API_BASE=$VITE_API_BASE
RUN npm run build

FROM docker.io/nginxinc/nginx-unprivileged:alpine
LABEL org.opencontainers.image.title="datashadow-web" \
      org.opencontainers.image.description="DataShadow web interface"
COPY web/nginx/default.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/web/dist /usr/share/nginx/html
EXPOSE 8080
