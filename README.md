# CaseCellShop Backend

Desafio técnico sênior — serviço backend com catálogo de produtos (cache multicamada), checkout assíncrono e observabilidade.

**Stack:** Node.js + TypeScript + Express + Redis (BullMQ) + prom-client (Prometheus) + Pino

---

## Como rodar

### Pré-requisitos

- Node.js 20+
- Docker + Docker Compose

### 1. Instalar dependências

```bash
npm install
```

### 2. Subir Redis via Docker

```bash
docker compose up redis -d
```

### 3. Configurar variáveis de ambiente

```bash
cp .env.example .env
# Edite conforme necessário (os defaults funcionam com o docker-compose)
```

### 4. Rodar em modo desenvolvimento

```bash
npm run dev
```

A API estará disponível em `http://localhost:3000`.

### 5. Rodar testes

```bash
npm test
```

Os testes **não** precisam de Redis ou Docker — usam mocks.

### 6. Verificar cobertura

```bash
npm run test:coverage
```

---

## Endpoints

| Método | Rota | Descrição |
|--------|------|-----------|
| `GET` | `/products` | Catálogo de produtos (com cache) |
| `POST` | `/checkout` | Iniciar checkout assíncrono |
| `GET` | `/orders/:orderId/status` | Status do pedido |
| `GET` | `/orders/queue/stats` | Stats da fila (interno) |
| `GET` | `/health` | Health check |
| `GET` | `/metrics` | Métricas Prometheus |

Documentação completa: [`openapi.yaml`](./openapi.yaml)

---

## Exemplo de uso com curl

```bash
# Listar produtos (veja o header X-Cache na resposta)
curl -i http://localhost:3000/products

# Iniciar checkout (com idempotência)
curl -i -X POST http://localhost:3000/checkout \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: $(uuidgen)" \
  -d '{"productId": "prod-001", "quantity": 1}'

# Consultar status (substitua o orderId retornado acima)
curl http://localhost:3000/orders/ord-<uuid>/status

# Ver métricas Prometheus (cache hits, checkout count, etc.)
curl http://localhost:3000/metrics | grep casecellshop
```

---

## Arquitetura

```
                    ┌─────────────────────────────────────┐
  HTTP Client  ───► │           Express API               │
                    │  middleware: correlationId, logger  │
                    └──────┬───────────────┬──────────────┘
                           │               │
               GET /products              POST /checkout
                           │               │
               ┌───────────▼──┐   ┌────────▼───────────┐
               │  L1 Cache    │   │  Stock Atomic       │
               │  (in-process)│   │  Decrement          │
               └───────────┬──┘   └────────┬───────────┘
                           │               │
               ┌───────────▼──┐   ┌────────▼───────────┐
               │  L2 Cache    │   │  Order Repository   │
               │  (Redis)     │   │  (in-memory/DB)     │
               └───────────┬──┘   └────────┬───────────┘
                           │               │
               ┌───────────▼──┐   ┌────────▼───────────┐
               │  ERP Mock    │   │  BullMQ Queue       │
               │  (simulated) │   │  (Redis)            │
               └──────────────┘   └────────┬───────────┘
                                           │
                                  ┌────────▼───────────┐
                                  │  Checkout Worker   │
                                  │  (retry + DLQ)     │
                                  └────────┬───────────┘
                                           │
                                  ┌────────▼───────────┐
                                  │  ERP API Mock      │
                                  │  (simulated)       │
                                  └────────────────────┘
```

---

## Decisões técnicas e trade-offs

### Cache multicamada
- **L1 (in-process Map):** TTL 30s, latência sub-ms. Não compartilhado entre instâncias — aceitável pois a inconsistência máxima é de 30s e os dados são produtos (raramente mudam).
- **L2 (Redis):** TTLs diferenciados — 15min para catálogo, 5min para preços, 30s para disponibilidade. Compartilhado por todas as instâncias.
- **Stampede prevention:** single-flight via Map de promises em andamento. Simplificação adequada para o demo — em produção, usaria Redlock ou PER (Probabilistic Early Recomputation).
- **Fallback:** dados desatualizados (`stale`) são servidos quando ERP e Redis estão indisponíveis, com header `X-Cache-Fallback: true` para rastreabilidade.

### Prevenção de overselling
- **Atomic conditional decrement:** a mutação síncrona do Map JavaScript é atômica no event loop single-thread do Node.js — equivalente ao `UPDATE stock SET qty = qty-1 WHERE qty >= 1` no banco.
- **Em produção:** a mesma lógica usaria uma transação SQL com `UPDATE ... WHERE quantity >= qty RETURNING quantity`, garantindo atomicidade entre múltiplos processos e servidores.

### Checkout assíncrono
- **Pub-after-write:** o pedido é gravado ANTES de publicar na fila (evita pedido fantasma no ERP sem registro na loja).
- **Job ID idempotente:** `jobId: checkout:${orderId}` — o BullMQ ignora tentativas de reenviar o mesmo job.
- **Retry:** backoff exponencial (1s × 2^n) com máximo de 5 tentativas, configurável via `.env`.
- **DLQ:** jobs falhos ficam na fila `checkout:failed` do BullMQ para inspeção e reconciliação manual.
- **Restauro de estoque:** em falha permanente, o stock é devolvido para prevenir perda permanente.

### Idempotência
- Header `Idempotency-Key` mapeado para `orderId` com TTL de 24h.
- Duplo clique retorna o mesmo `orderId` sem criar novo pedido ou decrementar estoque novamente.

### Observabilidade
- **Logs:** JSON estruturado via Pino. Campos obrigatórios: `timestamp`, `level`, `service`, `action`, `correlationId`, `requestId`, `orderId` (quando disponível).
- **Métricas:** Prometheus via prom-client em `/metrics`. Cache hits/misses, latências (histograma), contadores de checkout, depth da fila.
- **Traces:** stub com a mesma interface do OpenTelemetry SDK. Em produção: substituir por `@opentelemetry/sdk-node` com exporter para Datadog/Jaeger sem mudar o código da aplicação.

---

## Limitações e simplificações (por ser desafio técnico)

| Simplificação | O que seria em produção |
|---|---|
| In-memory Map para pedidos/estoque | PostgreSQL com transações e índices |
| ERP simulado com delay aleatório | HTTP client com circuit breaker (opossum) e timeout |
| Tracer stub | OpenTelemetry SDK com exporter para Datadog Agent |
| L1 cache sem LRU | node-cache ou lru-cache com limite de memória |
| Idempotência em Map | Tabela `idempotency_records` no banco com TTL index |
| Worker no mesmo processo | Worker em processo/container separado |
| Sem autenticação | JWT/OAuth2 via API Gateway |
| Race condition de idempotência | Distributed lock (Redlock) na verificação + criação |

---

## Dashboard Datadog — Exemplo

```yaml
# Exemplo de configuração conceitual de dashboard/alertas

Dashboard: CaseCellShop — Vitrine & Checkout

Widgets:
  - Timeseries: casecellshop_cache_hit_rate (hits / (hits + misses))
    Threshold alerta: < 80% por 15min → cache degradado

  - Timeseries: casecellshop_http_request_duration_ms{p95, route=/products}
    SLO: < 200ms em HIT, < 1s em MISS

  - Gauge: casecellshop_queue_dlq_depth
    Threshold alerta CRITICAL: > 0 → pedidos perdidos, acionar runbook

  - Timeseries: casecellshop_checkout_failed_total / casecellshop_checkout_created_total
    SLO: taxa de erro < 1%

  - Gauge: casecellshop_stock_oversell_prevented_total
    Threshold alerta CRITICAL: incremento > 0 → furo de estoque iminente

Runbook — DLQ não vazia:
  1. Verificar logs: action=worker.checkout.failed + motivo
  2. Verificar saúde do ERP: erp_api_latency_ms p95
  3. Se ERP saudável: reprocessar jobs via BullMQ UI ou script
  4. Se ERP degradado: aguardar recuperação, acionar time de ERP
  5. Verificar pedidos com status=failed: notificar clientes afetados
```

---

## Estrutura do projeto

```
casecellshop-backend/
├── src/
│   ├── index.ts              # Entry point, bootstrap, graceful shutdown
│   ├── config.ts             # Configurações centralizadas
│   ├── logger.ts             # Pino logger estruturado
│   ├── metrics.ts            # Counters, gauges, histograms (prom-client)
│   ├── cache/
│   │   ├── redis.ts          # Cliente Redis singleton
│   │   └── productCache.ts   # L1 + L2 cache, stampede prevention, fallback
│   ├── db/
│   │   └── inMemory.ts       # Repositórios in-memory (products, stock, orders)
│   ├── queue/
│   │   └── checkoutQueue.ts  # BullMQ queue setup e publish
│   ├── workers/
│   │   └── checkoutWorker.ts # BullMQ worker, retry, DLQ, stock restore
│   ├── middleware/
│   │   ├── correlationId.ts  # Inject/extract X-Correlation-Id
│   │   └── requestLogger.ts  # Structured HTTP logs + metrics
│   ├── routes/
│   │   ├── products.ts       # GET /products
│   │   ├── checkout.ts       # POST /checkout
│   │   └── orders.ts         # GET /orders/:id/status
│   └── tracing/
│       └── tracer.ts         # OpenTelemetry-compatible stub
├── tests/
│   ├── products.test.ts      # Cache behavior e contract
│   ├── checkout.test.ts      # Business rules, idempotency, stock
│   └── concurrency.test.ts   # Overselling prevention under concurrent load
├── openapi.yaml              # Contrato da API (OpenAPI 3.0)
├── PROMPTS.md                # Registro de prompts de IA utilizados
├── docker-compose.yml        # Redis + API
├── .env.example
├── package.json
└── tsconfig.json
```
