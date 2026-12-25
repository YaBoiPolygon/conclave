import path from 'node:path';
import { getConclavePaths, readJsonIfExists, writeJsonAtomic } from '../storage.js';
import type { AdapterResult, QuotaPoolStatus, ReachableModel } from '../types.js';
import {
  computeRequestFingerprint,
  type AdapterDoctorReport,
  type InvokeRequest,
  type ModelAdapter,
} from './types.js';

export const MOCK_MODELS: ReachableModel[] = [
  {
    route: 'mock',
    routeModelId: 'mock/claude-opus-5.6',
    canonicalModelId: 'anthropic/claude-opus-5.6',
    displayName: 'Claude Opus 5.6 (Mock)',
    lab: 'Anthropic',
    effort: 'high',
    poolId: 'mock:unlimited',
    supportsTools: true,
    supportsVision: true,
    supportsStructuredOutput: true,
    localSubscription: true,
    verified: true,
    available: true,
  },
  {
    route: 'mock',
    routeModelId: 'mock/gpt-6.3-astra',
    canonicalModelId: 'openai/gpt-6.3-astra',
    displayName: 'GPT-6.3 Astra (Mock)',
    lab: 'OpenAI',
    effort: 'high',
    poolId: 'mock:unlimited',
    supportsTools: true,
    supportsVision: true,
    supportsStructuredOutput: true,
    localSubscription: true,
    verified: true,
    available: true,
  },
  {
    route: 'mock',
    routeModelId: 'mock/gemini-4-neon',
    canonicalModelId: 'google/gemini-4-neon',
    displayName: 'Gemini 4 Neon (Mock)',
    lab: 'Google DeepMind',
    effort: 'high',
    poolId: 'mock:unlimited',
    supportsTools: true,
    supportsVision: true,
    supportsStructuredOutput: true,
    localSubscription: true,
    verified: true,
    available: true,
  },
];

function buildMockEcommerceFiles(): Array<{ path: string; content: string }> {
  const indexHtml = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Nordic Roasters — Specialty Coffee Storefront</title>
    <link rel="stylesheet" href="./styles.css" />
  </head>
  <body>
    <header class="site-header">
      <div class="container header-row">
        <a class="brand" href="#catalog">Nordic Roasters</a>
        <div class="header-actions">
          <label class="sr-only" for="search-input">Search coffee</label>
          <input id="search-input" type="search" placeholder="Search beans or gear..." autocomplete="off" />
          <button id="cart-toggle" type="button" class="btn-secondary" aria-expanded="false" aria-controls="cart-panel">
            Cart (<span id="cart-count">0</span>)
          </button>
        </div>
      </div>
    </header>

    <main id="catalog" class="container layout">
      <section aria-labelledby="catalog-heading">
        <div class="section-head">
          <h1 id="catalog-heading">Small-Batch Coffee &amp; Brewing Gear</h1>
          <div class="filters" role="group" aria-label="Filter products by category">
            <button type="button" class="filter-btn active" data-category="all">All</button>
            <button type="button" class="filter-btn" data-category="beans">Beans</button>
            <button type="button" class="filter-btn" data-category="gear">Gear</button>
          </div>
        </div>
        <div id="product-grid" class="product-grid" aria-live="polite"></div>
      </section>

      <aside id="cart-panel" class="cart-panel" aria-labelledby="cart-heading">
        <h2 id="cart-heading">Your Cart</h2>
        <ul id="cart-items" class="cart-items"></ul>
        <p id="cart-empty" class="muted">Your cart is empty. Add items from the catalog.</p>

        <dl class="totals">
          <div><dt>Subtotal</dt><dd id="subtotal">$0.00</dd></div>
          <div><dt>Tax (8%)</dt><dd id="tax">$0.00</dd></div>
          <div class="total-row"><dt>Total</dt><dd id="total">$0.00</dd></div>
        </dl>

        <form id="checkout-form" novalidate>
          <h3>Checkout</h3>
          <div class="field">
            <label for="customer-name">Full Name</label>
            <input id="customer-name" name="name" type="text" required minlength="2" placeholder="Ada Lovelace" />
          </div>
          <div class="field">
            <label for="customer-email">Email Address</label>
            <input id="customer-email" name="email" type="email" required placeholder="ada@example.com" />
          </div>
          <p id="form-error" class="form-error" role="alert" hidden></p>
          <p id="form-success" class="form-success" role="status" hidden></p>
          <button id="checkout-submit" type="submit" class="btn-primary">Place Order</button>
        </form>
      </aside>
    </main>

    <script src="./app.js"></script>
  </body>
</html>
`;

  const stylesCss = `:root {
  --bg: #0f1115;
  --surface: #171a21;
  --border: #2a303c;
  --text: #f3f6fa;
  --muted: #b3bcc9;
  --accent: #38bdf8;
  --accent-text: #04131c;
  --danger: #fca5a5;
  --success: #86efac;
}
* { box-sizing: border-box; }
body {
  margin: 0;
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  background: var(--bg);
  color: var(--text);
  line-height: 1.5;
}
.sr-only {
  position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px;
  overflow: hidden; clip: rect(0, 0, 0, 0); border: 0;
}
.container { max-width: 1120px; margin: 0 auto; padding: 0 1rem; }
.site-header {
  border-bottom: 1px solid var(--border);
  background: var(--surface);
  position: sticky; top: 0; z-index: 10;
}
.header-row {
  display: flex; align-items: center; justify-content: space-between;
  gap: 1rem; padding: 0.9rem 1rem; flex-wrap: wrap;
}
.brand { color: var(--text); text-decoration: none; font-weight: 700; font-size: 1.15rem; }
.header-actions { display: flex; gap: 0.75rem; align-items: center; }
input {
  background: var(--bg); color: var(--text); border: 1px solid var(--border);
  border-radius: 6px; padding: 0.5rem 0.7rem; font-size: 0.95rem;
}
input:focus, button:focus { outline: 2px solid var(--accent); outline-offset: 2px; }
button { cursor: pointer; border-radius: 6px; font-weight: 600; font-size: 0.9rem; border: 1px solid transparent; padding: 0.5rem 0.85rem; }
.btn-primary { background: var(--accent); color: var(--accent-text); width: 100%; }
.btn-secondary { background: transparent; color: var(--text); border-color: var(--border); }
.layout {
  display: grid; grid-template-columns: 1fr 340px; gap: 1.5rem;
  padding-top: 1.5rem; padding-bottom: 3rem; align-items: start;
}
.section-head { display: flex; justify-content: space-between; align-items: center; gap: 1rem; flex-wrap: wrap; margin-bottom: 1rem; }
h1 { font-size: 1.4rem; margin: 0; }
h2 { font-size: 1.15rem; margin: 0 0 0.75rem; }
h3 { font-size: 1rem; margin: 1.25rem 0 0.75rem; }
.filters { display: flex; gap: 0.5rem; }
.filter-btn { background: var(--surface); color: var(--text); border: 1px solid var(--border); }
.filter-btn.active { background: var(--accent); color: var(--accent-text); border-color: var(--accent); }
.product-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 1rem; }
.card {
  background: var(--surface); border: 1px solid var(--border); border-radius: 8px;
  padding: 1rem; display: flex; flex-direction: column; justify-content: space-between; gap: 0.75rem;
}
.card-cat { font-size: 0.75rem; text-transform: uppercase; letter-spacing: 0.06em; color: var(--muted); }
.card-title { font-size: 1rem; font-weight: 600; margin: 0.2rem 0; }
.card-price { font-variant-numeric: tabular-nums; font-weight: 700; color: var(--accent); }
.cart-panel {
  background: var(--surface); border: 1px solid var(--border); border-radius: 8px; padding: 1.1rem;
}
.cart-items { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 0.75rem; }
.cart-item {
  display: flex; justify-content: space-between; align-items: center; gap: 0.5rem;
  padding-bottom: 0.65rem; border-bottom: 1px solid var(--border);
}
.qty-controls { display: flex; align-items: center; gap: 0.4rem; }
.qty-btn { padding: 0.25rem 0.55rem; background: var(--bg); color: var(--text); border: 1px solid var(--border); }
.totals { margin: 1rem 0; padding-top: 0.75rem; border-top: 1px solid var(--border); }
.totals div { display: flex; justify-content: space-between; margin-bottom: 0.35rem; font-variant-numeric: tabular-nums; }
.totals dd { margin: 0; }
.total-row { font-weight: 700; font-size: 1.05rem; }
.field { display: flex; flex-direction: column; gap: 0.3rem; margin-bottom: 0.75rem; }
.muted { color: var(--muted); font-size: 0.9rem; }
.form-error { color: var(--danger); font-size: 0.88rem; margin: 0.5rem 0; }
.form-success { color: var(--success); font-size: 0.88rem; margin: 0.5rem 0; }
@media (max-width: 840px) {
  .layout { grid-template-columns: 1fr; }
}
`;

  const appJs = `const PRODUCTS = [
  { id: 'ethiopia-yirg', name: 'Ethiopia Yirgacheffe', category: 'beans', price: 22.00, notes: 'Jasmine, bergamot, white peach' },
  { id: 'kenya-nyeri', name: 'Kenya Nyeri AA', category: 'beans', price: 24.50, notes: 'Blackcurrant, grapefruit, cane sugar' },
  { id: 'colombia-huila', name: 'Colombia Huila Washed', category: 'beans', price: 19.50, notes: 'Caramel, red apple, milk chocolate' },
  { id: 'v60-dripper', name: 'Ceramic V60 Dripper', category: 'gear', price: 32.00, notes: 'Ribbed porcelain cone for crisp clarity' },
  { id: 'gooseneck-kettle', name: 'Precision Kettle 0.8L', category: 'gear', price: 78.00, notes: 'Balanced pour spout, stainless steel' },
  { id: 'burr-grinder', name: 'Hand Burr Grinder', category: 'gear', price: 95.00, notes: '38mm steel burrs, 40 click settings' },
];

const state = { category: 'all', search: '', cart: new Map() };

function formatMoney(n) { return '$' + n.toFixed(2); }

function renderProducts() {
  const grid = document.getElementById('product-grid');
  grid.innerHTML = '';
  const q = state.search.trim().toLowerCase();
  const visible = PRODUCTS.filter((p) => {
    const catOk = state.category === 'all' || p.category === state.category;
    const qOk = !q || p.name.toLowerCase().includes(q) || p.notes.toLowerCase().includes(q);
    return catOk && qOk;
  });

  if (visible.length === 0) {
    const p = document.createElement('p');
    p.className = 'muted';
    p.textContent = 'No matching products found.';
    grid.appendChild(p);
    return;
  }

  for (const prod of visible) {
    const card = document.createElement('article');
    card.className = 'card';
    card.dataset.productId = prod.id;
    card.innerHTML = \`
      <div>
        <div class="card-cat">\${prod.category}</div>
        <h2 class="card-title">\${prod.name}</h2>
        <p class="muted">\${prod.notes}</p>
      </div>
      <div>
        <div class="card-price">\${formatMoney(prod.price)}</div>
        <button type="button" class="btn-primary add-btn" data-id="\${prod.id}" style="margin-top:0.5rem">Add to Cart</button>
      </div>
    \`;
    grid.appendChild(card);
  }
}

function renderCart() {
  const list = document.getElementById('cart-items');
  const empty = document.getElementById('cart-empty');
  list.innerHTML = '';

  let count = 0;
  let subtotal = 0;
  for (const [id, qty] of state.cart.entries()) {
    const prod = PRODUCTS.find((p) => p.id === id);
    if (!prod || qty <= 0) continue;
    count += qty;
    subtotal += prod.price * qty;

    const li = document.createElement('li');
    li.className = 'cart-item';
    li.dataset.cartId = id;
    li.innerHTML = \`
      <div>
        <strong>\${prod.name}</strong>
        <div class="muted">\${formatMoney(prod.price)} each</div>
      </div>
      <div class="qty-controls">
        <button type="button" class="qty-btn dec-btn" data-id="\${id}" aria-label="Decrease quantity of \${prod.name}">-</button>
        <span class="qty-val" data-id="\${id}">\${qty}</span>
        <button type="button" class="qty-btn inc-btn" data-id="\${id}" aria-label="Increase quantity of \${prod.name}">+</button>
        <button type="button" class="qty-btn rm-btn" data-id="\${id}" aria-label="Remove \${prod.name}">x</button>
      </div>
    \`;
    list.appendChild(li);
  }

  empty.hidden = count > 0;
  const tax = subtotal * 0.08;
  const total = subtotal + tax;
  document.getElementById('cart-count').textContent = String(count);
  document.getElementById('subtotal').textContent = formatMoney(subtotal);
  document.getElementById('tax').textContent = formatMoney(tax);
  document.getElementById('total').textContent = formatMoney(total);
}

document.addEventListener('click', (e) => {
  const target = e.target;
  if (!(target instanceof HTMLElement)) return;
  if (target.classList.contains('filter-btn')) {
    state.category = target.dataset.category || 'all';
    document.querySelectorAll('.filter-btn').forEach((b) => b.classList.remove('active'));
    target.classList.add('active');
    renderProducts();
  } else if (target.classList.contains('add-btn') || target.classList.contains('inc-btn')) {
    const id = target.dataset.id;
    if (id) {
      state.cart.set(id, (state.cart.get(id) || 0) + 1);
      renderCart();
    }
  } else if (target.classList.contains('dec-btn')) {
    const id = target.dataset.id;
    if (id) {
      const next = (state.cart.get(id) || 1) - 1;
      if (next <= 0) state.cart.delete(id);
      else state.cart.set(id, next);
      renderCart();
    }
  } else if (target.classList.contains('rm-btn')) {
    const id = target.dataset.id;
    if (id) {
      state.cart.delete(id);
      renderCart();
    }
  }
});

document.getElementById('search-input').addEventListener('input', (e) => {
  state.search = e.target.value;
  renderProducts();
});

document.getElementById('checkout-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const errEl = document.getElementById('form-error');
  const okEl = document.getElementById('form-success');
  errEl.hidden = true;
  okEl.hidden = true;

  const name = document.getElementById('customer-name').value.trim();
  const email = document.getElementById('customer-email').value.trim();

  if (state.cart.size === 0) {
    errEl.textContent = 'Add at least one product to your cart before checking out.';
    errEl.hidden = false;
    return;
  }
  if (name.length < 2) {
    errEl.textContent = 'Please enter your full name (at least 2 characters).';
    errEl.hidden = false;
    return;
  }
  if (!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(email)) {
    errEl.textContent = 'Please enter a valid email address.';
    errEl.hidden = false;
    return;
  }

  okEl.textContent = 'Order confirmed for ' + name + ' (' + document.getElementById('total').textContent + ').';
  okEl.hidden = false;
  state.cart.clear();
  renderCart();
});

renderProducts();
renderCart();
`;

  return [
    { path: 'index.html', content: indexHtml },
    { path: 'styles.css', content: stylesCss },
    { path: 'app.js', content: appJs },
  ];
}

export class MockAdapter implements ModelAdapter {
  readonly route = 'mock' as const;
  readonly name = 'Deterministic Mock Adapter';
  readonly localSubscription = true;

  async discoverModels(): Promise<ReachableModel[]> {
    return MOCK_MODELS;
  }

  async checkQuota(): Promise<QuotaPoolStatus[]> {
    return [
      {
        poolId: 'mock:unlimited',
        adapterId: 'mock',
        label: 'Deterministic Mock Pool',
        available: true,
        minRemainingFraction: 1,
        buckets: [],
        checkedAt: new Date().toISOString(),
      },
    ];
  }

  async doctor(): Promise<AdapterDoctorReport> {
    return {
      route: 'mock',
      name: this.name,
      status: 'smoke_verified',
      binaryPath: null,
      version: '1.0.0',
      modelsDiscovered: MOCK_MODELS.length,
      pools: await this.checkQuota(),
      detail: 'Deterministic offline mock adapter supporting fault injection and full demo artifacts',
    };
  }

  async invoke(request: InvokeRequest): Promise<AdapterResult> {
    const started = Date.now();
    const fp = computeRequestFingerprint(request);

    request.onEvent?.({
      type: 'start',
      timestamp: new Date().toISOString(),
      route: 'mock',
      requestedModel: request.modelId,
    });

    if (request.signal?.aborted) {
      return {
        ok: false,
        route: 'mock',
        requestedModelId: request.modelId,
        resolvedModelId: request.modelId,
        effort: request.effort,
        text: '',
        usage: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, reasoningTokens: 0, totalTokens: 0 },
        durationMs: 0,
        exitCode: null,
        errorKind: 'canceled',
        errorMessage: 'Mock invocation canceled',
        fromReplay: false,
        fingerprint: fp,
      };
    }

    // Deterministic fault injection modes
    if (request.mockFault === 'quota_429') {
      return {
        ok: false,
        route: 'mock',
        requestedModelId: request.modelId,
        resolvedModelId: request.modelId,
        effort: request.effort,
        text: '',
        usage: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, reasoningTokens: 0, totalTokens: 0 },
        durationMs: 5,
        exitCode: 1,
        errorKind: 'rate_limit',
        errorMessage: 'Simulated HTTP 429 rate limit',
        retryAfterIso: new Date(Date.now() + 300_000).toISOString(),
        fromReplay: false,
        fingerprint: fp,
      };
    }
    if (request.mockFault === 'timeout') {
      return {
        ok: false,
        route: 'mock',
        requestedModelId: request.modelId,
        resolvedModelId: request.modelId,
        effort: request.effort,
        text: '',
        usage: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, reasoningTokens: 0, totalTokens: 0 },
        durationMs: 10,
        exitCode: null,
        errorKind: 'timeout',
        errorMessage: 'Simulated wall timeout',
        fromReplay: false,
        fingerprint: fp,
      };
    }
    if (request.mockFault === 'crash') {
      return {
        ok: false,
        route: 'mock',
        requestedModelId: request.modelId,
        resolvedModelId: request.modelId,
        effort: request.effort,
        text: '',
        usage: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, reasoningTokens: 0, totalTokens: 0 },
        durationMs: 5,
        exitCode: 137,
        errorKind: 'process_crash',
        errorMessage: 'Simulated subprocess crash (SIGKILL)',
        fromReplay: false,
        fingerprint: fp,
      };
    }
    if (request.mockFault === 'malformed_output') {
      return {
        ok: true,
        route: 'mock',
        requestedModelId: request.modelId,
        resolvedModelId: request.modelId,
        effort: request.effort,
        text: '{not valid json',
        usage: { inputTokens: 120, outputTokens: 8, cachedInputTokens: 0, reasoningTokens: 0, totalTokens: 128 },
        durationMs: 4,
        exitCode: 0,
        errorKind: null,
        errorMessage: null,
        fromReplay: false,
        fingerprint: fp,
      };
    }

    let payload: unknown;
    let text: string;

    if (request.stageRole === 'critic') {
      payload = {
        summary: `Cross-lab review by ${request.modelId}: verified functional structure, accessibility landmarks, and input validation.`,
        findings: [
          {
            id: 'crit-1',
            severity: 'low',
            category: 'accessibility',
            location: 'index.html',
            evidence: 'Search input has sr-only label and cart button exposes aria-expanded.',
            checkableCorrection: 'Confirm keyboard focus visibility across all interactive buttons during Playwright verification.',
          },
        ],
        approved: true,
      };
      text = JSON.stringify(payload, null, 2);
    } else if (request.taskClass === 'app_building' && (request.stageRole === 'implementer' || request.stageRole === 'synthesizer' || request.stageRole === 'repairer')) {
      const files = buildMockEcommerceFiles();
      payload = {
        summary: 'Generated runnable Nordic Roasters e-commerce storefront with catalog filtering, cart CRUD, tax/total calculation, checkout validation, and WCAG contrast.',
        files,
      };
      text = JSON.stringify(payload, null, 2);
    } else if (request.stageRole === 'architect') {
      payload = {
        summary: `Architecture plan drafted by ${request.modelId} for ${request.taskClass ?? 'general'} task.`,
        components: ['Semantic HTML storefront layout', 'Reactive cart state with deterministic tax math', 'Accessible checkout form validation'],
        risks: ['Mobile layout overflow under 390px viewport', 'Missing ARIA alerts on empty cart checkout'],
      };
      text = JSON.stringify(payload, null, 2);
    } else {
      text = `[Mock response from ${request.modelId} (${request.effort})]\nCompleted stage "${request.stageRole ?? 'specialist'}" for prompt snippet: ${request.prompt.slice(0, 120)}`;
      payload = { summary: text, answer: text };
    }

    // Stream two small chunks to exercise live SSE delta paths
    if (request.mockFault === 'partial_stream') {
      request.onEvent?.({ type: 'delta', timestamp: new Date().toISOString(), text: text.slice(0, 32) });
      return {
        ok: false,
        route: 'mock',
        requestedModelId: request.modelId,
        resolvedModelId: request.modelId,
        effort: request.effort,
        text: text.slice(0, 32),
        usage: { inputTokens: 150, outputTokens: 12, cachedInputTokens: 0, reasoningTokens: 0, totalTokens: 162 },
        durationMs: Date.now() - started,
        exitCode: 1,
        errorKind: 'process_crash',
        errorMessage: 'Simulated stream interruption mid-response',
        fromReplay: false,
        fingerprint: fp,
      };
    }

    const mid = Math.max(1, Math.floor(text.length / 2));
    request.onEvent?.({ type: 'delta', timestamp: new Date().toISOString(), text: text.slice(0, mid) });
    request.onEvent?.({ type: 'delta', timestamp: new Date().toISOString(), text: text.slice(mid) });
    request.onEvent?.({ type: 'complete', timestamp: new Date().toISOString(), ok: true });

    const inTok = Math.max(40, Math.ceil(request.prompt.length / 4));
    const outTok = Math.max(20, Math.ceil(text.length / 4));

    return {
      ok: true,
      route: 'mock',
      requestedModelId: request.modelId,
      resolvedModelId: request.modelId,
      effort: request.effort,
      text,
      structured: payload,
      usage: {
        inputTokens: inTok,
        outputTokens: outTok,
        cachedInputTokens: 0,
        reasoningTokens: 0,
        totalTokens: inTok + outTok,
      },
      durationMs: Math.max(1, Date.now() - started),
      exitCode: 0,
      errorKind: null,
      errorMessage: null,
      fromReplay: false,
      fingerprint: fp,
    };
  }
}

export class ReplayAdapter implements ModelAdapter {
  readonly route = 'replay' as const;
  readonly name = 'Deterministic Cassette Replay Adapter';
  readonly localSubscription = true;
  private readonly replayDir: string;

  constructor(homeDir?: string) {
    this.replayDir = getConclavePaths(homeDir).replayDir;
  }

  recordCassette(request: InvokeRequest, result: AdapterResult): string {
    const fp = computeRequestFingerprint(request);
    const file = path.join(this.replayDir, `${fp}.json`);
    writeJsonAtomic(file, {
      fingerprint: fp,
      recordedAt: new Date().toISOString(),
      route: request.route,
      modelId: request.modelId,
      effort: request.effort,
      promptTemplateVersion: request.promptTemplateVersion,
      result: { ...result, fromReplay: true, fingerprint: fp },
    });
    return fp;
  }

  async discoverModels(): Promise<ReachableModel[]> {
    return MOCK_MODELS.map((m) => ({
      ...m,
      route: 'replay',
      poolId: 'replay:local',
      displayName: m.displayName.replace('(Mock)', '(Replay)'),
    }));
  }

  async checkQuota(): Promise<QuotaPoolStatus[]> {
    return [
      {
        poolId: 'replay:local',
        adapterId: 'replay',
        label: 'Local Replay Cassettes',
        available: true,
        minRemainingFraction: 1,
        buckets: [],
        checkedAt: new Date().toISOString(),
      },
    ];
  }

  async doctor(): Promise<AdapterDoctorReport> {
    return {
      route: 'replay',
      name: this.name,
      status: 'smoke_verified',
      binaryPath: null,
      version: '1.0.0',
      modelsDiscovered: MOCK_MODELS.length,
      pools: await this.checkQuota(),
      detail: 'Offline cassette replay; fails explicitly on cache miss and never falls back to live inference',
    };
  }

  async invoke(request: InvokeRequest): Promise<AdapterResult> {
    const fp = computeRequestFingerprint(request);
    const file = path.join(this.replayDir, `${fp}.json`);
    const cached = readJsonIfExists<{ result: AdapterResult }>(file);
    if (!cached) {
      return {
        ok: false,
        route: 'replay',
        requestedModelId: request.modelId,
        resolvedModelId: request.modelId,
        effort: request.effort,
        text: '',
        usage: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, reasoningTokens: 0, totalTokens: 0 },
        durationMs: 0,
        exitCode: null,
        errorKind: 'unavailable',
        errorMessage: `Replay cassette miss for fingerprint ${fp.slice(0, 12)} (strict offline replay never switches to live inference)`,
        fromReplay: true,
        fingerprint: fp,
      };
    }

    request.onEvent?.({
      type: 'start',
      timestamp: new Date().toISOString(),
      route: 'replay',
      requestedModel: request.modelId,
    });
    if (cached.result.text) {
      request.onEvent?.({ type: 'delta', timestamp: new Date().toISOString(), text: cached.result.text });
    }
    request.onEvent?.({ type: 'complete', timestamp: new Date().toISOString(), ok: cached.result.ok });
    return { ...cached.result, fromReplay: true, fingerprint: fp };
  }
}
