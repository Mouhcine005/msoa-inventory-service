# LAB 9 · Inventory · Mouhcine Ayar

## Problem 1 · Autoscaling

**Q1a.** HPA. The load changes during the day, so we change the number of pods. VPA changes the size of each pod, and using it on the same CPU signal as HPA makes the two conflict. PostgreSQL holds the stock, so all replicas see the same data.

**Q1b.** Utilization = usage / request. Regular: 40 / 200 = 20 %. Flash sale: 180 / 200 = 90 %.

**Q1c.** desired = ceil(current × utilization / target)

- Regular: ceil(3 × 20 / 70) = ceil(0.857) = 1
- Flash sale: ceil(3 × 90 / 70) = ceil(3.857) = 4

**Q2–Q3.** `kubernetes/hpa.yaml` and a 200m CPU request. See the commands below. `labs/lab9` also has a simulator that fixes CPU at exactly 40m or 180m.

| Scenario | Theory | Observed CPU per pod | Observed replicas |
|---|---|---|---|
| Regular | 1 | | |
| Flash sale | 4 | | |

## Problem 2 · JWT (when LAB9=1)

| Endpoint | Access |
|---|---|
| GET /health, GET /ready | public |
| GET /api/inventory/{id}, POST /api/inventory/check | customer, admin, partner with stock:read |
| PATCH /api/inventory/{id} | partner with stock:write |
| POST /api/inventory/reserve, /release | Orders certificate only |

Claims: iss, aud, sub, role, scope, iat, exp, jti. Lifetime: 15 minutes at most. Checks: RS256 signature, issuer, audience, dates, role. The service checks them itself, so bypassing the gateway does not help. It never calls Auth per request. No token or a bad token gets 401; a valid token without the right gets 403.

## Problem 3 · mTLS

Protected link: Orders → Inventory (REST reserve and release on 8443, gRPC stock check on 50051). One lab CA signs a certificate for each service. Each side verifies the other against the CA, and Inventory also requires the name `orders`.

| Client certificate | Result |
|---|---|
| Orders, signed by the CA | accepted |
| Shipping, signed by the CA | 403, wrong identity |
| none | TLS handshake fails |
| self-signed, named orders | TLS handshake fails |

## Problem 4 · Partner access

Client: the third-party inventory system. Resource owner: the merchant. Resource: stock quantities. Scopes: stock:read and stock:write. It cannot reserve, release or reach other services. Flow: OAuth 2.0 client credentials. Auth issues the token (demonstrated in `labs/lab9`); Inventory is the resource server and enforces the scopes.

## Test

`npm test` with `TEST_DATABASE_URL` runs `tests/lab9.test.mjs`. It needs openssl on PATH.

## Kubernetes

Build and load the new image first. Replace NAMESPACE. Metrics Server is required.

```sh
docker build -t msoa-inventory:split-local .
kubectl -n NAMESPACE apply -f kubernetes/deployment.yaml -f kubernetes/service.yaml -f kubernetes/hpa.yaml
kubectl -n NAMESPACE rollout restart deployment/inventory
kubectl -n NAMESPACE get hpa inventory -w
```

Run the load inside the cluster, so the Service spreads it over the pods. Start at 50 requests per second, then raise it for the flash sale.

```sh
kubectl -n NAMESPACE run load --image=msoa-inventory:split-local --image-pull-policy=IfNotPresent --restart=Never --command -- node scripts/load.mjs 50 http://inventory:8083/api/inventory/1
kubectl -n NAMESPACE top pods -l app=inventory
kubectl -n NAMESPACE delete pod load
```

To enable security, only after Auth and Orders are ready:

```sh
node scripts/lab9-certs.mjs
kubectl -n NAMESPACE create secret generic inventory-lab9-tls --from-file=ca.crt=certs/ca.crt --from-file=inventory.crt=certs/inventory.crt --from-file=inventory.key=certs/inventory.key --from-file=jwt-public.pem=certs/jwt-public.pem
kubectl -n NAMESPACE patch deployment inventory --patch-file kubernetes/lab9-patch.yaml
```
