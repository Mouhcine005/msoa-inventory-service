# MSOA Inventory service

**Ownership** · Mouhcine Ayar

Stock checks, atomic reservation and idempotent release. Inventory owns `inventory.sqlite` and initializes it from the product seed.

Orders calls Inventory over gRPC for the initial stock decision in LAB4 mode. REST reservation and release still control stock mutations. gRPC listens on port 50051 when `LAB4=1`.

## Run locally

Use Node.js 24+ and npm. Copy the environment template and set `INTERNAL_KEY` to the output of `openssl rand -hex 32`. Use the same key across one deployment. Each service can start from its own checkout.

```sh
cp .env.example .env
npm ci
npm run start:env
```

In another terminal, check that the process responds.

```sh
curl -fsS http://127.0.0.1:8083/health
```

The [OpenAPI specification](contracts/inventory.openapi.json) documents the service interfaces. Example service route is `GET /api/inventory/1`. The gRPC contract is in [inventory.proto](contracts/inventory.proto).

## Build and deploy

```sh
docker build -t msoa-inventory:split-local .
docker run --rm --env-file .env -p 127.0.0.1:8083:8083 -e INVENTORY_GRPC_ADDRESS=0.0.0.0:50051 -p 127.0.0.1:50051:50051 \
  -v msoa-inventory-data:/data msoa-inventory:split-local
```

The image runs as the non-root Node user. The named volume retains this service’s SQLite data. To publish for LAB6, tag the image under your Docker Hub account and push it. Set `MSOA_INVENTORY_IMAGE` in the platform environment to that full tag.

The [Kubernetes Deployment](kubernetes/deployment.yaml) and [ClusterIP Service](kubernetes/service.yaml) are the LAB7 configuration for the team’s single-node demo. The platform runner creates the namespace and credentials and deploys the shared dependencies. Use the platform README for the full checkout workflow.

Source revision · [Maaskk/msoa-ecommerce at e070962](https://github.com/Maaskk/msoa-ecommerce/tree/e0709620a13ad5895b2a9d53760a76800b852d0d)
