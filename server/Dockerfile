FROM docker.io/library/golang:1.26-alpine AS builder

WORKDIR /app

COPY go.mod ./
RUN go mod download

COPY . .
RUN CGO_ENABLED=0 GOOS=linux go build -ldflags="-w -s" -o datashadow-server .

# Distroless: CA certificates, tzdata and the binary, with no shell or package
# manager. The binary is static (CGO_ENABLED=0), so it needs nothing else.
FROM gcr.io/distroless/static-debian12:nonroot

LABEL org.opencontainers.image.title="datashadow-server" \
      org.opencontainers.image.description="DataShadow API server"

WORKDIR /app
COPY --from=builder /app/datashadow-server .

# Unprivileged. The server writes nothing, so Compose can run it as any id.
USER 65532:65532

# Soft memory limit so Go hands memory back after bursts. Roughly 80% of the
# container's memory; override with the GOMEMLIMIT environment variable.
ENV GOMEMLIMIT=200MiB \
    PORT=8080

EXPOSE 8080

HEALTHCHECK --interval=10s --timeout=4s --retries=3 CMD ["./datashadow-server", "-healthcheck"]

ENTRYPOINT ["./datashadow-server"]
