// Deliberately no framework — a private link and a couple of screens
// don't need a build step (portal-v0-spec.md §8, "keep it simple").
const app = document.getElementById('app');

function tokenFromHash() {
  const match = /token=([^&]+)/.exec(location.hash);
  return match
    ? decodeURIComponent(match[1])
    : localStorage.getItem('portal_client_token');
}

let token = tokenFromHash();
if (token) localStorage.setItem('portal_client_token', token);

// --- Signing in with Microsoft or Google (issue #342, sso-spec.md §2b) ---------------------------
// A contact either opens the one-time link its admin passed on (`#contact=<token>`), which ties its
// first identity, or signs in from here with no link. The provider comes back through the portal's
// callback host to `#sso=<code>`, which this page redeems with the secret it kept for the trip. All
// three values live in the fragment, which a browser never sends to a server, and are read once.

const SSO_FAILED =
  'That sign-in did not work. Try again, or use the private link you were sent.';

function takeFragment(name) {
  const match = new RegExp(`^#${name}=([A-Za-z0-9_.-]{1,200})$`).exec(location.hash);
  if (!match) return null;
  history.replaceState(null, '', location.pathname + location.search);
  return match[1];
}

/** Session storage for the trip to the provider: read once (and removed), or written. */
function kept(key, value) {
  try {
    if (value === undefined) {
      const held = sessionStorage.getItem(key);
      sessionStorage.removeItem(key);
      return held;
    }
    sessionStorage.setItem(key, value);
    return value;
  } catch {
    return null;
  }
}

function newBinding() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

async function leaveForProvider(provider, link) {
  const binding = newBinding();
  if (kept('portal_sso_binding', binding) === null) {
    return 'This browser will not keep what a sign-in needs. Use the private link you were sent.';
  }
  if (link) kept('portal_contact_link', link);
  const res = await fetch('/api/client/sso/start', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(link ? { provider, binding, link } : { provider, binding }),
  });
  if (!res.ok) {
    return res.status === 404
      ? 'This sign-in link is not valid any more. Ask for a new one.'
      : SSO_FAILED;
  }
  location.assign((await res.json()).url);
  return '';
}

const PROVIDER_LABEL = { google: 'Google', microsoft: 'Microsoft' };

async function renderSignIn(message, link) {
  let providers = [];
  try {
    const res = await fetch('/api/client/sso/providers');
    if (res.ok) providers = (await res.json()).providers;
  } catch {
    // no buttons: the private link is still the way in
  }
  app.innerHTML = `
    ${message ? `<p class="error" role="alert">${escapeHtml(message)}</p>` : ''}
    <p>${
      link
        ? 'Sign in with your Microsoft or Google account to finish setting up your access.'
        : providers.length > 0
          ? 'Sign in with your Microsoft or Google account, or use the private link you were sent.'
          : 'No access link found. Use the private link you were sent.'
    }</p>
    <div class="sso">${providers
      .map(
        (p) =>
          `<button data-provider="${escapeHtml(p)}">Continue with ${escapeHtml(PROVIDER_LABEL[p] || p)}</button>`,
      )
      .join(' ')}</div>
  `;
  app.querySelectorAll('[data-provider]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const problem = await leaveForProvider(btn.dataset.provider, link);
      if (problem) renderSignIn(problem, link);
    });
  });
}

/** Back from a provider: redeems the code, linking first when a sign-in link started the trip. */
async function redeemReturn(code) {
  const binding = kept('portal_sso_binding');
  const link = kept('portal_contact_link');
  if (code === 'refused' || !binding) return renderSignIn(SSO_FAILED, link);
  const res = await fetch('/api/client/sso/redeem', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(link ? { code, binding, link } : { code, binding }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    return renderSignIn(res.status === 409 ? body.error || SSO_FAILED : SSO_FAILED, link);
  }
  token = (await res.json()).token;
  localStorage.setItem('portal_client_token', token);
  return renderHome();
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    ...options,
    headers: { ...(options.headers || {}), Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    const error = new Error(body.error || `request failed (${res.status})`);
    error.status = res.status;
    throw error;
  }
  return res.json();
}

function statusBadge(status) {
  return `<span class="status ${escapeHtml(status)}">${escapeHtml(String(status).replaceAll('_', ' '))}</span>`;
}

/** Statuses after a delivery: the translation is there to download (issue #177). */
const DELIVERED_STATUSES = ['delivered', 'changes_requested', 'accepted'];

/**
 * The review of a delivery (issue #177, portal-v0-spec.md §2c): accept it, or ask for changes
 * with a comment that may name one delivered file. Only on a delivered order.
 *
 * @param {{id: number, status: string}} order
 * @param {{id: number, filename: string}[]} deliveredFiles
 */
function reviewSection(order, deliveredFiles) {
  if (order.status === 'changes_requested') {
    return `<p>You asked for changes. We will deliver again here once they are made.</p>`;
  }
  if (order.status !== 'delivered') return '';
  return `
    <h2>Your review</h2>
    <p class="muted">Accept the delivery if it is done, or tell us what should change.</p>
    <button id="accept-delivery">Accept the delivery</button>
    <form id="request-changes">
      <label for="change-comment">What should change</label>
      <textarea id="change-comment" name="comment" rows="5" maxlength="2000" required></textarea>
      <label for="change-file">About which file</label>
      <select id="change-file" name="deliveredFileId">
        <option value="">The whole delivery</option>
        ${deliveredFiles.map((f) => `<option value="${f.id}">${escapeHtml(f.filename)}</option>`).join('')}
      </select>
      <button type="submit" class="secondary">Ask for changes</button>
      <p class="error" id="review-error" role="alert"></p>
    </form>`;
}

// The portal's ISO 4217 code, filled into the page by the server (issue #327); every amount
// is formatted from it, never with a symbol written here.
const CURRENCY = document.querySelector('meta[name="portal-currency"]')?.content;

function money(n, digits = 2) {
  if (n == null) return '—';
  return CURRENCY
    ? new Intl.NumberFormat(undefined, {
        style: 'currency',
        currency: CURRENCY,
        // A per-word rate may need more places than the currency's own; an amount never does.
        ...(digits > 2 ? { maximumFractionDigits: digits } : {}),
      }).format(n)
    : n.toFixed(2);
}

function escapeHtml(s) {
  return String(s).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
}

// A plain link can't carry the bearer token, so a download is a fetch
// with the token in the header, handed to the browser as a blob.
async function downloadFile(path, filename) {
  const res = await fetch(path, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || `download failed (${res.status})`);
  }
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function wireDownloads(root) {
  root.querySelectorAll('[data-download]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        await downloadFile(btn.dataset.download, btn.dataset.filename);
      } catch (err) {
        alert(err.message);
      } finally {
        btn.disabled = false;
      }
    });
  });
}

function fileRows(files, downloadPath) {
  if (files.length === 0) return '<tr><td colspan="3" class="muted">none</td></tr>';
  return files
    .map(
      (f) => `<tr>
        <td>${escapeHtml(f.filename)}</td>
        <td>${f.byteSize.toLocaleString()} bytes</td>
        <td>${
          downloadPath
            ? `<button class="secondary" data-download="${escapeHtml(downloadPath(f))}" data-filename="${escapeHtml(f.filename)}">Download</button>`
            : ''
        }</td>
      </tr>`,
    )
    .join('');
}

/**
 * The terms beside a price (issue #160, portal-v0-spec.md §2b): the delivery date confirmed and any
 * rush surcharge, or, while no date is confirmed, the date the client asked for, so the page never
 * reads as if it promised one. Escaped text, or empty.
 */
function termsLine(order) {
  const parts = [];
  if (order.deliveryDate != null)
    parts.push(`Delivery by ${escapeHtml(order.deliveryDate)}`);
  else if (order.requestedDate != null)
    parts.push(`You asked for delivery by ${escapeHtml(order.requestedDate)}`);
  if (order.rushPercent != null)
    parts.push(`includes a ${escapeHtml(order.rushPercent)}% rush surcharge`);
  return parts.join(' · ');
}

/**
 * What an approval sends: the price and the delivery date its button showed (§2b). A button that
 * showed no date says so with `null`, so an order dated since the page loaded is refused, not
 * approved unseen.
 *
 * @param price the button's `data-price`
 * @param delivery the button's `data-delivery`, empty for none
 */
function approvalOf(price, delivery) {
  return { price: Number(price), deliveryDate: delivery === '' ? null : delivery };
}

/**
 * What the client's plan covers of a request (issue #220, portal-v0-spec.md §10): the words per
 * target the price was worked out with. The price is what is charged on top of the plan.
 */
function planCoverageLine(plan) {
  if (!plan) return '';
  const parts = plan.lines.map(
    (l) =>
      `${escapeHtml(l.tgtLang)}: ${escapeHtml(l.covered)} of ${escapeHtml(l.words)} words`,
  );
  return `<p>Covered by your plan: ${parts.join('; ')}. The price is what is charged on top of your plan.</p>`;
}

/** The client's plan in force and what is left of it now, or nothing without one. */
function planSection(plan) {
  if (!plan) return '';
  return `<h2>Your plan</h2>
    <p>${escapeHtml(plan.monthlyWords)} words a month, from ${escapeHtml(plan.startsOn)} until
    ${escapeHtml(plan.endsOn)}. Unused words carry over for ${escapeHtml(plan.carryOverMonths)}
    month(s). Words available now: <strong>${escapeHtml(plan.balance.available)}</strong>.</p>`;
}

async function renderOrderDetail(id) {
  let detail;
  try {
    detail = await api(`/api/client/orders/${id}`);
  } catch (err) {
    app.innerHTML = `<p class="error" role="alert">${escapeHtml(err.message)}</p>`;
    return;
  }
  const { order, sourceFiles, deliveredFiles, events, plan } = detail;

  app.innerHTML = `
    <button class="secondary" id="back">&larr; All requests</button>
    <h2>Request #${order.id} ${statusBadge(order.status)}</h2>
    <p>${escapeHtml(order.srcLang)} &rarr; ${escapeHtml(order.tgtLangs.join(', '))}</p>
    ${order.previousOrderId == null ? '' : `<p class="muted">A new version of request #${order.previousOrderId}: only new or changed text is quoted.</p>`}
    <p class="muted">Words: ${order.wordCount ?? 'estimate pending'} · Price: ${money(order.price)}</p>
    ${termsLine(order) === '' ? '' : `<p>${termsLine(order)}</p>`}
    ${planCoverageLine(plan)}
    ${order.notes ? `<p class="muted">${escapeHtml(order.notes)}</p>` : ''}

    <h2>Your translation</h2>
    ${
      deliveredFiles.length > 0
        ? ''
        : `<p class="muted">Files will appear here once the translation is delivered.</p>`
    }
    <table>
      <tr><th>File</th><th>Size</th><th></th></tr>
      ${fileRows(deliveredFiles, (f) => `/api/client/orders/${order.id}/delivered-files/${f.id}`)}
    </table>
    ${reviewSection(order, deliveredFiles)}

    <h2>Files you sent</h2>
    <table>
      <tr><th>File</th><th>Size</th><th></th></tr>
      ${fileRows(sourceFiles, null)}
    </table>

    <h2>History</h2>
    <table>
      <tr><th>When</th><th>Status</th><th>Note</th></tr>
      ${events
        .map(
          (e) =>
            `<tr><td>${new Date(e.createdAt).toLocaleString()}</td><td>${statusBadge(e.toStatus)}</td><td>${escapeHtml(e.note ?? '')}${
              e.deliveredFileId == null
                ? ''
                : ` <span class="muted">(about ${escapeHtml(deliveredFiles.find((f) => f.id === e.deliveredFileId)?.filename ?? 'a delivered file')})</span>`
            }</td></tr>`,
        )
        .join('')}
    </table>
  `;

  app.querySelector('#back').addEventListener('click', renderHome);
  wireDownloads(app);
  wireReview(order.id);
}

/** Wires the review section `reviewSection` printed, if there is one. */
function wireReview(orderId) {
  const accept = app.querySelector('#accept-delivery');
  const form = app.querySelector('#request-changes');
  if (!accept || !form) return;
  const error = app.querySelector('#review-error');
  accept.addEventListener('click', async () => {
    accept.disabled = true;
    try {
      await api(`/api/client/orders/${orderId}/accept`, { method: 'POST' });
      renderOrderDetail(orderId);
    } catch (err) {
      error.textContent = err.message;
      accept.disabled = false;
    }
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const comment = form.comment.value;
    const file = form.deliveredFileId.value;
    try {
      await api(`/api/client/orders/${orderId}/request-changes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          comment,
          ...(file === '' ? {} : { deliveredFileId: Number(file) }),
        }),
      });
      renderOrderDetail(orderId);
    } catch (err) {
      error.textContent = err.message;
    }
  });
}

// The client's own memory and glossary (backlog #162): theirs to take at any
// time, as TMX and CSV. Shown only when something is linked to them.
function resourcesSection(resources) {
  if (resources.length === 0) return '';
  const labels = { tm: 'Translation memory (TMX)', glossary: 'Glossary (CSV)' };
  return `
    <h2>Your memory and glossary</h2>
    <p class="muted">These belong to you. Download them whenever you like.</p>
    ${resources
      .map(
        (r) => `<div class="card">
          <strong>${escapeHtml(r.name)}</strong>
          <div class="muted">${escapeHtml(labels[r.kind] ?? r.kind)}</div>
          <button class="secondary" data-download="/api/client/resources/${escapeHtml(r.kind)}/export"
            data-filename="${escapeHtml(r.filename)}">Download</button>
        </div>`,
      )
      .join('')}
  `;
}

/**
 * The target languages a client can order from `src` (issue #412): those one of its rates prices
 * from that source, sorted. Never `src` itself, and never a direction no rate covers, because an
 * order for such a pair is accepted and then sits with no price.
 *
 * @param {{srcLang: string, tgtLang: string}[]} rates the client's rates (`/api/client/rates`)
 * @param {string} src the chosen source language
 * @returns {string[]}
 */
function targetLangsFor(rates, src) {
  const targets = rates
    .filter((r) => r.srcLang === src && r.tgtLang !== src)
    .map((r) => r.tgtLang);
  return [...new Set(targets)].sort();
}

/**
 * The source languages a client can order from: each one some rate prices into another language,
 * sorted. A language that is only ever a target is not a source.
 *
 * @param {{srcLang: string, tgtLang: string}[]} rates the client's rates
 * @returns {string[]}
 */
function sourceLangs(rates) {
  return [...new Set(rates.map((r) => r.srcLang))]
    .filter((src) => targetLangsFor(rates, src).length > 0)
    .sort();
}

/**
 * The delivered requests the form offers to update (spec §4a). An update keeps its source
 * language, so one whose source has no rate any more could not be priced and is left out.
 *
 * @param {{status: string, srcLang: string}[]} orders the client's orders
 * @param {string[]} sources the source languages the form offers
 */
function updatableOrders(orders, sources) {
  // An update follows a delivery that is done, never one whose round of changes is open (§2c).
  return orders.filter(
    (o) =>
      (o.status === 'delivered' || o.status === 'accepted') &&
      sources.includes(o.srcLang),
  );
}

/** The `<option>`s of a language list. A rate's languages are text an admin typed. */
function langOptions(langs) {
  return langs
    .map((l) => `<option value="${escapeHtml(l)}">${escapeHtml(l)}</option>`)
    .join('');
}

async function renderHome() {
  if (!token) return renderSignIn('');

  let me, orders, rates, resources, plan;
  try {
    [me, orders, rates, resources, { plan }] = await Promise.all([
      api('/api/client/me'),
      api('/api/client/orders'),
      api('/api/client/rates'),
      api('/api/client/resources'),
      api('/api/client/plan'),
    ]);
  } catch (err) {
    // A link the admin turned off, or a session that ended: sign in again.
    if (err.status === 401) {
      localStorage.removeItem('portal_client_token');
      token = null;
      return renderSignIn('');
    }
    app.innerHTML = `<p class="error" role="alert">${escapeHtml(err.message)}</p>`;
    return;
  }

  // Only what a rate prices can be picked (issue #412). With no rate there is nothing to order,
  // so the page says that instead of showing a form with two empty lists.
  const sources = sourceLangs(rates);

  app.innerHTML = `
    <p>Welcome, ${escapeHtml(me.name)}.</p>
    ${planSection(plan)}

    <h2>New translation request</h2>
    ${
      sources.length === 0
        ? `<p class="muted">No language pair is priced for you yet, so a request cannot be placed
            here. Please contact us to set one up.</p>`
        : `<form id="new-order">
      <label for="order-src">Source language</label>
      <select id="order-src" name="srcLang" required></select>

      <label for="order-tgt">Target language(s) — hold Ctrl/Cmd to select more than one</label>
      <select id="order-tgt" name="tgtLangs" multiple required style="height: 5rem"></select>

      <div id="update-of-field" hidden>
        <label for="order-update-of">Is this a new version of a request we already delivered? (optional)</label>
        <select id="order-update-of" name="updateOf">
          <option value="">No, a new request</option>
        </select>
        <p class="muted">We quote only the text that is new or changed, and confirm the figure before you approve.</p>
      </div>

      <label for="order-files">Files</label>
      <input id="order-files" type="file" name="files" multiple required
        accept=".docx,.pptx,.xlsx,.pdf,.txt" />

      <label for="order-date">Delivery date you would like (optional)</label>
      <input id="order-date" type="date" name="requestedDate" />
      <p class="muted">We confirm the delivery date with the price, before you approve.</p>

      <label for="order-notes">Notes (optional)</label>
      <textarea id="order-notes" name="notes" rows="3"></textarea>

      <button type="submit">Submit request</button>
      <p class="muted" style="margin-top:0.5rem">
        You'll see an estimated price once we confirm the word count.
      </p>
      <p class="error" role="alert" id="new-order-error"></p>
    </form>`
    }

    <h2>Your requests</h2>
    <div id="orders"></div>
    ${resourcesSection(resources)}
  `;
  wireDownloads(app);

  if (sources.length > 0) wireOrderForm(rates, sources, orders);

  const ordersDiv = app.querySelector('#orders');
  if (orders.length === 0) {
    ordersDiv.innerHTML = `<p class="muted">No requests yet.</p>`;
  } else {
    ordersDiv.innerHTML = orders
      .map(
        (o) => `
      <div class="card">
        <strong>#${o.id}</strong> ${escapeHtml(o.srcLang)} → ${escapeHtml(o.tgtLangs.join(', '))}
        ${statusBadge(o.status)}${o.previousOrderId == null ? '' : ` <span class="muted">update of #${o.previousOrderId}</span>`}
        <div class="muted">Words: ${o.wordCount ?? 'estimate pending'} · Price: ${money(o.price)}</div>
        ${termsLine(o) === '' ? '' : `<div>${termsLine(o)}</div>`}
        ${
          // The button names the price and the date it approves, and carries both (§2b).
          o.status === 'submitted'
            ? `<button data-approve="${o.id}" data-price="${o.price}" data-delivery="${escapeHtml(o.deliveryDate ?? '')}" ${o.price == null ? 'disabled title="Waiting on a word-count estimate before you can approve."' : ''}>${
                o.price == null
                  ? 'Approve'
                  : `Approve ${escapeHtml(money(o.price))}${o.deliveryDate == null ? '' : `, delivery by ${escapeHtml(o.deliveryDate)}`}`
              }</button>`
            : ''
        }
        <button class="secondary" data-detail="${o.id}">${
          o.status === 'delivered'
            ? 'Download and review'
            : DELIVERED_STATUSES.includes(o.status)
              ? 'Download translation'
              : 'Details'
        }</button>
      </div>`,
      )
      .join('');

    ordersDiv.querySelectorAll('[data-detail]').forEach((btn) => {
      btn.addEventListener('click', () => renderOrderDetail(btn.dataset.detail));
    });

    ordersDiv.querySelectorAll('[data-approve]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try {
          // The price and the date shown are the approval: if the order was re-priced or
          // re-dated since this page loaded, the server refuses (409).
          await api(`/api/client/orders/${btn.dataset.approve}/approve`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(approvalOf(btn.dataset.price, btn.dataset.delivery)),
          });
          renderHome();
        } catch (err) {
          alert(err.message);
          // Show the order as it is now, current price included.
          renderHome();
        }
      });
    });
  }
}

/**
 * Fills and wires the new-request form `renderHome` printed: the language lists, the update
 * choice and the submission. The target list always belongs to the chosen source (issue #412).
 *
 * @param {{srcLang: string, tgtLang: string}[]} rates the client's rates
 * @param {string[]} sources `sourceLangs(rates)`, not empty
 * @param {object[]} orders the client's orders
 */
function wireOrderForm(rates, sources, orders) {
  const srcSelect = app.querySelector('select[name="srcLang"]');
  const tgtSelect = app.querySelector('select[name="tgtLangs"]');
  const showTargets = (src) => {
    tgtSelect.innerHTML = langOptions(targetLangsFor(rates, src));
  };
  srcSelect.innerHTML = langOptions(sources);
  // A single select shows its first option, so the targets start as that source's.
  showTargets(sources[0]);
  srcSelect.addEventListener('change', () => showTargets(srcSelect.value));

  // A delivered request can be updated (spec §4a). Choosing one fixes the
  // languages to its own: the server only accepts the same source language.
  const delivered = updatableOrders(orders, sources);
  const updateSelect = app.querySelector('select[name="updateOf"]');
  if (delivered.length > 0) {
    app.querySelector('#update-of-field').hidden = false;
    for (const o of delivered) {
      updateSelect.add(
        new Option(`#${o.id} ${o.srcLang} → ${o.tgtLangs.join(', ')}`, o.id),
      );
    }
    updateSelect.addEventListener('change', () => {
      const picked = delivered.find((o) => String(o.id) === updateSelect.value);
      if (!picked) return;
      srcSelect.value = picked.srcLang;
      // Setting a value fires no change event: the targets are refilled here. A target of
      // the earlier request that has no rate now is not in the list, so it is not selected.
      showTargets(picked.srcLang);
      for (const opt of tgtSelect.options)
        opt.selected = picked.tgtLangs.includes(opt.value);
    });
  }

  app.querySelector('#new-order').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const errorEl = form.querySelector('#new-order-error');
    errorEl.textContent = '';

    const data = new FormData();
    data.append('srcLang', form.srcLang.value);
    for (const opt of form.tgtLangs.selectedOptions) data.append('tgtLangs', opt.value);
    data.append('notes', form.notes.value);
    if (form.requestedDate.value) data.append('requestedDate', form.requestedDate.value);
    if (form.updateOf.value) data.append('updateOf', form.updateOf.value);
    for (const file of form.files.files) data.append('files', file, file.name);

    try {
      const res = await fetch('/api/client/orders', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: data,
      });
      if (!res.ok) throw new Error((await res.json()).error || 'submission failed');
      renderHome();
    } catch (err) {
      errorEl.textContent = err.message;
    }
  });
}

const returning = takeFragment('sso');
const contactLink = returning === null ? takeFragment('contact') : null;
if (returning !== null) redeemReturn(returning);
else if (contactLink !== null) renderSignIn('', contactLink);
else renderHome();
