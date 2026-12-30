# Lab index · Inventory (Mouhcine Ayar)

| Lab | Topic | Where |
|---|---|---|
| 2 | Original Inventory service | [labs/lab2](lab2) |
| 3 | API contract | [contracts/inventory.openapi.json](../contracts/inventory.openapi.json) |
| 4 | gRPC and messaging | [inventory.proto](../contracts/inventory.proto), [inventory-rpc.mjs](../backend/communication/inventory-rpc.mjs), [outbox.mjs](../backend/communication/outbox.mjs) |
| 5 | Service registration and discovery | [registration.mjs](../backend/infrastructure/registration.mjs) |
| 6 | Container image | [Dockerfile](../Dockerfile) |
| 7 | Kubernetes | [kubernetes/](../kubernetes) |
| 8 | PostgreSQL | [main README](../README.md), [postgres.yaml](../kubernetes/postgres.yaml) |
| 9 | Resilience and security | [docs/LAB9.md](../docs/LAB9.md), [demo copy](lab9) |

Lab 9 is a self-contained copy with its own runtime and fixtures for the other services. The real service implements it too. Live Kubernetes readings are still pending.
