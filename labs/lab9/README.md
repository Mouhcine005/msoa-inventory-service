# LAB 9 · INVENTORY · Mouhcine Ayar

**Separate stock access from reservation rights**

Open TERMINAL-RESULTS.txt for the recorded local checks. On macOS double-click RUN.command or run `node --no-warnings lab9/demo.mjs --live --open` in this folder. On Windows use RUN.bat and open the printed URL. Linux users can run the same Node command and open the printed address. Use Node 24 and OpenSSL 3 on PATH. No npm install. Ctrl+C ends the session. Run `npm test` for an automatic test and exit.

## Individual demonstration

My assigned file is [the inventory service](backend/services/inventory/index.mjs). Look at [verification and mutual TLS](lab9/security.mjs), [runtime](backend/shared/runtime.mjs), [browser](lab9/screen.html), [gateway](lab9/gateway.mjs) and [test cases](lab9/demo.mjs). The surrounding services are included as a self-contained integration fixture. Each folder runs independently with a fresh database, generated credentials and loopback ports. Run one folder at a time. The browser controls demonstrate Orders. The terminal shows the assertions for each service.

## Q1–3 · Resilience

Use horizontal scaling because the changing workload can be distributed between pods. VPA changes resources per pod and would change the denominator for this CPU-based HPA. Avoid two controllers acting on the same CPU signal. Kubernetes reacts to measured load. The 20:00–22:00 schedule alone does not trigger it.

|Period|Average usage per pod|Request|Utilization|Desired replicas starting at three|
|---|---:|---:|---:|---:|
|Regular|40m|200m|20%|ceil(3 × 20 / 70) = 1|
|Flash sale|180m|200m|90%|ceil(3 × 90 / 70) = 4|

The target is 140m per pod. Bounds are 1–6. Assuming fixed total demand, 120m on one pod gives 60% and 540m on four gives 67.5%. Starting independently from three matters. Applying the second formula directly to a single pod at 90% would yield two.

### Kubernetes exercise

Use Docker, a local Kubernetes context with Metrics Server and an image loaded into that cluster. Verify context first. The isolated deployment runs a CPU simulator for inventory, keeping artificial traffic away from business data. LAB9.yaml includes its deployment and autoscaling/v2 HPA. DEPLOYMENT-PATCH.yaml supplies the matching resources for the LAB7 deployment if the container has the same name. Use a shared transactional data store before scaling actual writes because separate local SQLite files would diverge.

```sh
kubectl config current-context
kubectl top nodes
docker build -t lab9-inventory:local .
# For kind only, load the locally built image into the selected cluster
# kind load docker-image lab9-inventory:local
kubectl apply -f LAB9.yaml
kubectl rollout status deployment/lab9-inventory
kubectl get hpa lab9-inventory -w
```

In a second terminal take several readings after the metrics pipeline catches up.

```sh
kubectl top pods -l lab9=inventory
kubectl get deployment lab9-inventory
kubectl describe hpa lab9-inventory
kubectl delete -f LAB9.yaml
kubectl apply -f LAB9.yaml
kubectl set env deployment/lab9-inventory CPU_M=180
kubectl rollout status deployment/lab9-inventory
kubectl get hpa lab9-inventory -w
# After observing the first change, run these in another terminal
kubectl top pods -l lab9=inventory
kubectl get pods -l lab9=inventory
kubectl describe hpa lab9-inventory
kubectl delete -f LAB9.yaml
```

|Observed metric|Regular|Flash|
|---|---|---|
|Local CPU measured|See CPU.txt|See CPU.txt|
|Kubernetes CPU and replicas|Pending live cluster|Pending live cluster|

Record the first HPA decision at three ready pods. Sustained 180m per pod can eventually reach six because every new simulator also consumes CPU. Sampling, readiness, tolerance and scale-down stabilization affect timing. Recreating the isolated deployment resets it. Never delete the original application for this experiment.

## Q4–7 · Client security

GET /api/inventory/{id} and POST /api/inventory/check require a customer or admin. Reserve and release are for Orders only. PATCH /api/inventory/{id} accepts stock:write from warehouse.

GET /health and preflight OPTIONS are public. Login returns a signed RS256 token containing iss, aud, sub, role, scope, iat, exp and jti. Auth verifies passwords against salted scrypt hashes. A 15-minute lifetime limits exposure. Verify signature with the trusted public key, expected algorithm, issuer, audience, dates and role locally. Gateway forwards the Authorization Bearer header. Every service independently checks the JWT on protected client routes, including direct calls. A valid identity still needs permission for that resource. Logout clears the client session and already issued access tokens expire by time. The gateway demo includes test-only sign-in helpers for fictional accounts.

|Orders check|HTTP|Reason|
|---|---:|---|
|Missing token|401|Caller has no authenticated identity|
|Invalid signature or expired|401|JWT verification failed|
|Another customer's order|403|Valid subject lacks ownership|
|Owner|200|Identity and ownership match|

See TERMINAL-RESULTS.txt for service-specific responses. The lab browser keeps tokens in memory and sends them with fetch. The earlier LAB6 frontend request helper is included for comparison. Browser and gateway traffic uses loopback HTTP locally. Use HTTPS at the real edge.

## Q8–10 · Service identity

Orders reserves stock during creation and releases the reservation during cancellation via mutual TLS.

A temporary lab CA signs a certificate per service with its DNS name in SAN. Each side verifies the certificate chain. The client verifies the server name. The server requests a client certificate and authorizes the signed service name against the receiver policy. Orders → Payments is the selected link. A valid Orders identity executes capture and refund. Missing or self-signed client certificates fail during TLS before HTTP. Shipping has a valid CA chain but a forbidden identity and receives HTTP 403. The demo stores test identities in one temporary directory for orchestration. Use isolated per-service key mounts in a deployment. Keep the CA offline and expose only the JWT public key to verifiers.

## Q11–12 · Partner delegation

The warehouse client can read and set stock quantities. A read-only warehouse token receives 403 when writing. Reservation and release are outside the partner grant.

Each partner acts as a confidential machine client. The merchant controls financial and stock data. The supplier manages its own product listings under store policy. Auth issues a 5-minute access token after Basic client authentication and a form-encoded client_credentials grant. Partner secrets never go into browser JavaScript.

|Client|Resource|Allowed scopes|Restriction|
|---|---|---|---|
|Accounting|GET /api/payments|payments:read|Projected financial records only|
|Warehouse|GET and PATCH /api/inventory/:id|stock:read stock:write|Quantities only|
|Supplier|POST /api/products and PATCH /api/products/:id|products:create products:write|Owner must match sub|

The handout assigns Orders no external partner resource. Partner tokens at Orders return 403. An excessive scope request returns 400 invalid_scope at the issuer. A token with an insufficient scope at the resource returns 403.

## Reuse and boundaries

This uses our LAB6 Node/SQLite service handlers in synchronous mode. The lab isolates JWT, HTTPS and OAuth from broker infrastructure. LAB4 broker and gRPC modes are disabled. Orders checks quantities via Inventory reservation. LAB7 provides the deployment pattern. LAB8 is never named in the handout. Live cluster monitoring is outstanding. Synthetic tests demonstrate local behavior only.

References · [HPA](https://kubernetes.io/docs/tasks/run-application/horizontal-pod-autoscale/) · [JWT](https://www.rfc-editor.org/rfc/rfc7519) · [OAuth client credentials](https://www.rfc-editor.org/rfc/rfc6749#section-4.4) · [mTLS](https://www.rfc-editor.org/rfc/rfc8446)
