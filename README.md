# callmap

[![CI](https://github.com/CodexManvik/callmap/actions/workflows/ci.yml/badge.svg)](https://github.com/CodexManvik/callmap/actions/workflows/ci.yml)

Finds which services call which, straight from a repo. Every edge comes with the file and line that proves it.

It started as the prototype behind a PRD I wrote after trying an AI coding tool's dependency graph on Online Boutique (11 services, 5 languages). The tool's chat could explain the call graph correctly, but its Graph view showed none of the 16 service-to-service edges. This is the missing piece: read the code and the deployment config, and produce the edges.

```
$ callmap extract microservices-demo -o out/boutique.json
12 units, 9 proto services, 17 edges
  cartservice -> redis-cart (infra)  [wiring, inferred]  src/cartservice/src/Startup.cs:29
  checkoutservice -> cartservice  [grpc, resolved]  src/checkoutservice/main.go:325
  checkoutservice -> paymentservice  [grpc, resolved]  src/checkoutservice/main.go:370
  frontend -> shoppingassistantservice  [wiring, inferred]  src/frontend/main.go:139
  loadgenerator -> frontend  [http, inferred]  src/loadgenerator/Dockerfile:52
  ...
$ callmap score out/boutique.json tests/fixtures/online-boutique.truth.json
edges found 16/16 (recall 100%, precision 100%)
  gRPC 14/14   HTTP 2/2   kind correct 16/16
```

The 17th edge goes to infrastructure (a data store), which the ground truth doesn't count, so the scorer leaves it out. For `frontend -> shoppingassistantservice` the cited line is where the address is read from config; the HTTP call itself is at `handlers.go:464`.

## How it works

1. **Units.** A directory with a Dockerfile is a deployable unit. A Dockerfile nested inside another unit (a `genproto` build helper) is not a new one.
2. **Protos.** Reads every `.proto` for service and rpc names.
3. **Servers.** Finds who implements each service: Go `RegisterXServer`, Python `add_XServicer_to_server`, Node `addService(...X.service)` (also when wrapped over lines), Java `XGrpc.XImplBase`, C# `XBase`, C++ `X::Service`.
4. **Clients.** Finds who calls each service: Go `NewXClient`, Python `XStub`, Node/TypeScript `new XClient`, Java stub types, C# `XClient`. Generated files (`*.pb.go`, `*_pb2_grpc.py`, "DO NOT EDIT" headers) and tests are skipped, because a file that only declares a stub is not a caller. An edge exists when a hand-written client meets a server in another unit.
5. **Wiring.** Reads env vars in Kubernetes Deployments and Docker Compose services (resolving `${VAR}` from `.env`) whose value names another unit, such as `CURRENCY_ADDR=currency:7000`. This is how plain HTTP calls are found. It is kept only when the owner's own code reads the variable, so unused config doesn't create edges. `OTEL_*` variables are ignored: every service exports telemetry, and that isn't a dependency between them.

Edge confidence: `resolved` (client and server both found in code), `inferred` (wiring plus a code reference), `declared` (wiring only, shown with `--declared`).

## Results

| Repo | Result |
|---|---|
| Online Boutique @ cd7185d | **16/16** against a ground truth I mapped by hand before running anything (14 gRPC, 2 HTTP), and nothing extra between application units. The generated-stub traps (email and recommendation hold `CurrencyService` stubs but never call it) are correctly absent. It also reports one edge to infrastructure (cartservice → redis-cart), which the truth doesn't count. |
| **Bank of Anthos @ f2d05f7 (held out)** | The ground truth (7 HTTP edges, traced by hand) was committed *before* callmap was run on this repo ([commit 4c78c2d](https://github.com/CodexManvik/callmap/commit/4c78c2d)). **First run: 1 of 7 edges (14% recall, 100% precision).** It exposed two real gaps: services built without a Dockerfile (Jib) weren't units, and addresses supplied through a Kubernetes ConfigMap (`envFrom`) weren't read. I fixed both generally, plus datastore detection from the Dockerfile's base image, and it now scores **7 of 7 (100% / 100%)**. Because I fixed it after seeing the result, 7/7 is a development score. The honest held-out number is the first run. |
| OpenTelemetry Demo @ bc82e79 | 43 edges (28 between application units, 15 to infrastructure such as flagd, Kafka, databases and valkey), **not scored** (no ground truth). An independent reviewer opened the cited line for the 14 edges from `checkout` and `frontend` and about 25 others; none were fabricated. It found gRPC, HTTP through `.env`-resolved compose wiring (checkout → email, checkout → shipping, shipping → quote), Kafka, WebSocket and the Envoy proxy routes. Known misses are listed under Limits. |

Online Boutique is also where I tuned the patterns, so 16/16 there is a regression test, not a generalisation claim. The OpenTelemetry Demo was the first repo the tool had not been tuned on. It, and the tests written alongside it, exposed bugs that are now fixed and covered, which makes it a development set from then on, not a held-out test (Bank of Anthos was then the held-out test: ground truth committed first, first run 1 of 7, fixed afterwards). The bugs: wrapped registrations, a nested `genproto` Dockerfile counted as a unit, CRLF files giving wrong line numbers, and single-line `service` blocks in the proto parser.

## Into ServiceMap

`callmap push` creates the services and dependencies in a [ServiceMap](https://github.com/CodexManvik/servicemap) catalog (kafka-like targets become `async`, databases `datastore`, everything else `sync`; cycles are skipped and reported):

```
$ callmap push out/boutique.json --api http://localhost:3100 --team boutique
ServiceMap: 12 services created (0 already there), 16 dependencies added
$ curl localhost:3100/api/services/currencyservice/blast-radius
checkoutservice:1  frontend:1  loadgenerator:2
```

That is the answer to "who is affected if CurrencyService changes?" that took an AI chat 44 s and about 5k tokens to work out by hand, now a database query from a graph the code produced. Note that blast radius here is service-level: it assumes the change is to the service's contract.

## Limits

- Pattern matching, not a parser. Dynamic dispatch, service discovery through a registry, and calls built from computed hosts are invisible.
- Edges are between units, not methods. It doesn't yet say which rpc is called.
- Rust (tonic), Ruby and PHP servers are not recognised as gRPC servers; their HTTP edges are found through wiring only.
- An env var that a framework reads on its own (Locust's `LOCUST_HOST`) never appears in code, so it only shows with `--declared`.
- Code that lives outside the owner's directory but is copied in by its Dockerfile (the OpenTelemetry Demo's `mcp` and `agent` read `APPLICATION_ENDPOINT` from `src/shared`) is not seen, so those edges are missed.
- The wiring owner is the compose service name or Deployment name. If that differs from the directory name, its wiring edges are lost.
- Every compose file is read, including optional overlays, so optional services appear as ordinary edges.
- Helm templates (`{{ }}`) are skipped.
- Infrastructure that has a Dockerfile (Kafka, a proxy) is treated as a unit; infrastructure that doesn't (flagd, databases) is an edge with `targetKind: "infra"`. Neither has a richer type yet.
- If two units register the same proto service, the first one found wins and the clash is listed in `notes.ambiguousServers`.

## Use

```
npm install
npm test                     # 20 tests on synthetic repos, no network
node src/cli.js extract <repo> [-o out.json] [--declared]
node src/cli.js score out.json truth.json
```

Needs Node 20+. The one dependency is `yaml`.

## How it was built

Built with Claude Code, directed from the findings of a product review of Code0. The ground truth was fixed by hand before the tool ran, the tool is tested on synthetic repos so no network or clone is needed, and a separate reviewer agent audited the claims against the OpenTelemetry Demo's source before release. Commits carry the `Co-Authored-By` trailer.

## Related

- The PRD this prototype supports: [code0-blast-radius](https://github.com/CodexManvik/code0-blast-radius), `submission/04_PRD_blast_radius.md` (FR-1 to FR-6).
- The graph UI that can display these edges: [ServiceMap](https://github.com/CodexManvik/servicemap) (ServiceMap).
