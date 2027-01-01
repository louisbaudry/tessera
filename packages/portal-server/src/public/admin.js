const app = document.getElementById('app');

let token = sessionStorage.getItem('portal_admin_token');

async function api(path, options = {}) {
  const res = await fetch(path, {
    ...options,
    headers: { ...(options.headers || {}), Authorization: `Bearer ${token}` },
  });
  if (res.status === 401) {
    sessionStorage.removeItem('portal_admin_token');
    token = null;
    renderLogin('Session expired — please log in again.');
    throw new Error('unauthorized');
  }
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || `request failed (${res.status})`);
  }
  if (res.status === 204) return null;
  return res.json();
}

function renderLogin(message = '') {
  app.innerHTML = `
    <form id="login-form" class="card" style="max-width:20rem">
      <label>Email<input type="email" name="email" required /></label>
      <label>Password<input type="password" name="password" required /></label>
      <button type="submit">Log in</button>
      <p class="error" role="alert" id="login-error">${escapeHtml(message)}</p>
    </form>
  `;
  app.querySelector('#login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errorEl = app.querySelector('#login-error');
    errorEl.textContent = '';
    try {
      const res = await fetch('/api/admin/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: e.target.email.value,
          password: e.target.password.value,
        }),
      });
      if (!res.ok) throw new Error((await res.json()).error || 'login failed');
      const { token: newToken } = await res.json();
      token = newToken;
      sessionStorage.setItem('portal_admin_token', token);
      renderOrderList();
    } catch (err) {
      errorEl.textContent = err.message;
    }
  });
}

function statusBadge(status) {
  return `<span class="status ${escapeHtml(status)}">${escapeHtml(String(status).replaceAll('_', ' '))}</span>`;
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

function fileRows(files, downloadPath, withCounts = false, withChanged = false) {
  if (files.length === 0) {
    return `<tr><td colspan="${4 + (withCounts ? 1 : 0) + (withChanged ? 1 : 0)}" class="muted">none</td></tr>`;
  }
  return files
    .map(
      (f) => `<tr>
        <td>${escapeHtml(f.filename)}</td>
        <td>${escapeHtml(f.contentType)}</td>
        <td>${f.byteSize.toLocaleString()}</td>
        ${withCounts ? `<td>${f.wordCount == null ? '—' : f.wordCount.toLocaleString()}</td>` : ''}
        ${withChanged ? `<td>${changedCell(f)}</td>` : ''}
        <td><button class="secondary" data-download="${escapeHtml(downloadPath(f))}" data-filename="${escapeHtml(f.filename)}">Download</button></td>
      </tr>`,
    )
    .join('');
}

// An update order's per-file figure (portal-v0-spec.md §4a): the words in new
// or changed sentences, and whether there was an earlier file to compare with.
function changedCell(f) {
  if (f.changedWordCount == null) return '—';
  const n = f.changedWordCount.toLocaleString();
  return f.comparedToFileId == null ? `${n} <span class="muted">(new file)</span>` : n;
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

// The moves the admin may make. A delivery is the client's to accept or to send back with a
// request for changes (issue #177, spec §2c); the server refuses those moves from the admin.
const NEXT_STATUSES = {
  submitted: ['approved', 'cancelled'],
  approved: ['in_progress', 'cancelled'],
  in_progress: ['delivered', 'cancelled'],
  delivered: [],
  changes_requested: ['in_progress'],
  accepted: [],
  cancelled: [],
};

/** What the status line says when the admin has no move to make. */
const NO_MOVE = {
  delivered: 'waiting on the client: they accept the delivery or ask for changes',
};

/**
 * The open request for changes, if the order has one: the last event into `changes_requested`
 * while the order is still there (issue #177).
 */
function openChangeRequest(order, events, deliveredFiles) {
  if (order.status !== 'changes_requested') return '';
  const request = [...events].reverse().find((e) => e.toStatus === 'changes_requested');
  if (!request) return '';
  const round = events.filter((e) => e.toStatus === 'changes_requested').length;
  const file =
    request.deliveredFileId == null
      ? 'the whole delivery'
      : (deliveredFiles.find((f) => f.id === request.deliveredFileId)?.filename ??
        'a delivered file');
  return `<div class="card">
      <h3>Changes requested (round ${round})</h3>
      <p class="muted">About ${escapeHtml(file)}, ${escapeHtml(request.createdAt)}</p>
      <p>${escapeHtml(request.note ?? '')}</p>
      <p class="muted">Start the work again (in progress), then deliver the new files.</p>
    </div>`;
}

// A rate with a per-file minimum prices each file on its own (portal-v0-spec.md
// §4b), so the admin confirms a count for every file instead of one total. The
// pre-fill is the same advice as the single total: the uploads' counts, or the
// changed words of an update order; a file with none is left blank.
function perFileForm(order, sourceFiles, suggested) {
  const rows = sourceFiles
    .map((f) => {
      const value = f.confirmedWordCount ?? suggested[f.id] ?? '';
      return `<tr>
        <td>${escapeHtml(f.filename)}</td>
        <td><input type="number" min="0" step="1" data-file-id="${f.id}" value="${value}" aria-label="Words in ${escapeHtml(f.filename)}" style="width:8rem" /></td>
      </tr>`;
    })
    .join('');
  const hint =
    order.wordCount != null
      ? ''
      : 'Pre-filled from the uploads’ counts where there are any. An estimate: check each, then confirm to price.';
  return `<form id="wc-form">
    <p class="muted">A rate on this order counts each file as at least a set number of words, so the price needs the words in each file. The order’s word count is their sum.</p>
    <table>
      <tr><th>File</th><th>Words</th></tr>
      ${rows}
    </table>
    <button type="submit">Set &amp; price</button>
  </form>
  <p class="muted">${hint}</p>`;
}

/**
 * The pricing form for an order whose rate prices by match band against the client's memory
 * (issue #159, portal-v0-spec.md §4c): words per band for each target, pre-filled from what the
 * order was priced with, else from the last count against the memory. Each target's bands must
 * add up to the same total, the order's words; the server refuses any other split.
 */
function bandForm(order, priceBands, priced, suggested) {
  const start = priced ?? suggested;
  const cells = (band) =>
    order.tgtLangs
      .map((tgt) => {
        const value = start?.byTarget?.[tgt]?.[band.band] ?? (start ? 0 : '');
        return `<td><input type="number" min="0" step="1" data-tgt="${escapeHtml(tgt)}" data-band="${escapeHtml(band.band)}" value="${escapeHtml(value)}" aria-label="${escapeHtml(band.label)}, ${escapeHtml(tgt)}" style="width:7rem" /></td>`;
      })
      .join('');
  const hint = priced
    ? ''
    : suggested
      ? 'Pre-filled from the count against the client’s memory. An estimate: check it, then confirm to price.'
      : 'No count against the client’s memory yet. Count it, or enter the words per band yourself (all under New words is the full rate).';
  return `<form id="wc-form">
    <p class="muted">A rate on this order prices words the client’s memory already holds at a share of the rate. Each language’s bands must add up to the order’s words.</p>
    <table>
      <tr><th>Band</th>${order.tgtLangs.map((t) => `<th>${escapeHtml(t)}</th>`).join('')}</tr>
      ${priceBands.map((b) => `<tr><td>${escapeHtml(b.label)}</td>${cells(b)}</tr>`).join('')}
    </table>
    <button type="submit">Set &amp; price</button>
  </form>
  <p class="muted">${hint}</p>`;
}

/**
 * The last count of the order's files against the client's memory (§4c), per file and target,
 * or a line saying there is none. Advice: nothing here prices.
 */
function memoryAnalysisSection(analysis, sourceFiles, priceBands, hasClientMemory) {
  if (!hasClientMemory) {
    return '<p class="muted">No memory is linked to this client, so the files cannot be counted against one.</p>';
  }
  const button =
    '<button class="secondary" id="memory-analysis" type="button">Count against the client’s memory</button>';
  if (!analysis) return `<p>${button}</p>`;
  const name = (fileId) =>
    sourceFiles.find((f) => f.id === fileId)?.filename ?? `File ${fileId}`;
  const rows = analysis.files
    .map((f) => {
      if (!f.bands) {
        return `<tr><td>${escapeHtml(name(f.fileId))}</td><td colspan="2" class="muted">Not counted (only a Word file in a language with word spacing can be)</td></tr>`;
      }
      return Object.entries(f.bands)
        .map(
          ([tgt, words]) =>
            `<tr><td>${escapeHtml(name(f.fileId))}</td><td>${escapeHtml(tgt)}</td><td>${escapeHtml(
              priceBands
                .filter((b) => (words[b.band] ?? 0) > 0)
                .map((b) => `${b.label}: ${words[b.band]}`)
                .join('; ') || 'No words',
            )}</td></tr>`,
        )
        .join('');
    })
    .join('');
  return `<details>
    <summary>Counted against the client’s memory on ${escapeHtml(analysis.analysedAt.slice(0, 16).replace('T', ' '))} UTC</summary>
    <table><tr><th>File</th><th>Into</th><th>Words by band</th></tr>${rows}</table>
  </details>
  <p>${button}</p>`;
}

/** The admin's own date, `YYYY-MM-DD` in local time (solo-translator-spec.md D5), never UTC's. */
function localToday() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * Opens an order's printable quote (issue #179, D3). The window opens before the fetch, so a popup
 * blocker sees the click; the page comes back as HTML with no script and is shown from a blob.
 */
async function openQuote(orderId) {
  const win = window.open('', '_blank');
  try {
    const res = await fetch(
      `/api/admin/orders/${orderId}/quote?today=${encodeURIComponent(localToday())}`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    if (!res.ok) throw new Error((await res.json()).error || 'no quote');
    const url = URL.createObjectURL(new Blob([await res.text()], { type: 'text/html' }));
    if (win) win.location.href = url;
    else location.href = url;
  } catch (err) {
    win?.close();
    alert(err.message);
  }
}

/**
 * The delivery date and rush surcharge the pricing form says (issue #160, portal-v0-spec.md §2b):
 * no date and no rush unless given. The box decides whether the order is rush, so a percentage
 * left in the field of an order that is not rush is ignored. The server checks both again.
 *
 * @param date the date field's value, `YYYY-MM-DD` or empty
 * @param rush whether the rush box is ticked
 * @param percent the percentage field's value
 * @param max the largest percentage, as the server sent it (portal-core's `RUSH_PERCENT_MAX`;
 *   the page keeps no copy, so the two cannot disagree)
 * @returns `{ deliveryDate, rushPercent }`, or `{ error }` for a percentage that is not one
 */
function pricingTerms(date, rush, percent, max) {
  const deliveryDate = date.trim() === '' ? null : date.trim();
  if (!rush) return { deliveryDate, rushPercent: null };
  const text = String(percent).trim();
  const n = /^[0-9]+$/.test(text) ? Number(text) : NaN;
  if (!Number.isInteger(n) || n < 1 || n > max) {
    return { error: `A rush surcharge is a whole percentage from 1 to ${max}.` };
  }
  return { deliveryDate, rushPercent: n };
}

/**
 * What the admin's approval of an order sends: how the client gave it, and the price and the
 * delivery date this page showed, as the client's own approval carries what theirs showed (§2a,
 * §2b). A date of `null` says the page showed none.
 */
function approvalPayload(order, how) {
  return { note: how, price: order.price, deliveryDate: order.deliveryDate ?? null };
}

/** The terms beside a price: the delivery date and any rush surcharge, as escaped text. */
function termsLine(order) {
  const parts = [];
  if (order.deliveryDate != null)
    parts.push(`Delivery by ${escapeHtml(order.deliveryDate)}`);
  if (order.rushPercent != null)
    parts.push(`includes a ${escapeHtml(order.rushPercent)}% rush surcharge`);
  return parts.join(', ');
}

/**
 * What the client's plan covers of an order (issue #220, §10), as the pricing stored it: per target,
 * the words and the words covered. A client on a plan with an unpriced order gets a line saying
 * the price will come from the plan.
 */
function planNote(plan, planInForce) {
  if (plan) {
    const lines = plan.lines
      .map(
        (l) =>
          `<li>${escapeHtml(l.tgtLang)}: ${escapeHtml(l.covered)} of ${escapeHtml(l.words)} words covered by the plan${l.overage > 0 ? `, ${escapeHtml(l.overage)} over it` : ''}</li>`,
      )
      .join('');
    return `<div class="card"><p>Priced from the client's plan. The price is what is charged on top of it: the overage and any rush surcharge.</p><ul>${lines}</ul></div>`;
  }
  return planInForce
    ? `<p class="muted">This client has a plan in force: the price will come from the plan, not the rates.</p>`
    : '';
}

async function renderOrderDetail(id) {
  const {
    order,
    sourceFiles,
    suggestedWordCount,
    needsFileWordCounts,
    suggestedFileWordCounts,
    deliveredFiles,
    events,
    sendsEmail,
    defaultRushPercent,
    rushPercentMax,
    pricesByBand,
    hasClientMemory,
    memoryAnalysis,
    bandWords,
    priceBands,
    plan,
    planInForce,
  } = await api(`/api/admin/orders/${id}`);
  // Pricing by band (issue #159, §4c), unless a pair needs counts per file: the two never mix. A
  // client on a plan is priced from the plan, never by band (issue #220, §10).
  const byBand = pricesByBand && !needsFileWordCounts && !planInForce;
  // Without mail the notice only reaches the server's log (issue #414). Anything but a plain
  // `true` reads as off: the form must not promise an email it cannot vouch for.
  const deliveredNote =
    sendsEmail === true ? 'notifies client' : 'mail is off: the client is not emailed';

  app.innerHTML = `
    <button class="secondary" id="back">&larr; All orders</button>
    <h2>Order #${order.id} ${statusBadge(order.status)}</h2>
    <p>${escapeHtml(order.srcLang)} &rarr; ${escapeHtml(order.tgtLangs.join(', '))}</p>
    ${order.previousOrderId == null ? '' : `<p>Update of order <a href="#" id="previous-order">#${order.previousOrderId}</a>: the figure below counts only new or changed sentences.</p>`}
    <p class="muted">${escapeHtml(order.notes || '')}</p>
    ${openChangeRequest(order, events, deliveredFiles)}
    ${planNote(plan, planInForce)}

    <div class="card">
      ${
        // The client's wish, shown and never copied into the field: a date is promised only
        // when the admin types it (§2b).
        order.requestedDate == null
          ? ''
          : `<p>Client asked for delivery by ${escapeHtml(order.requestedDate)}.</p>`
      }
      <label for="delivery-date">Delivery date you commit to (optional; shown to the client with the price)</label>
      <input type="date" id="delivery-date" form="wc-form" value="${escapeHtml(order.deliveryDate ?? '')}" style="width:12rem" />
      <label><input type="checkbox" id="rush" form="wc-form" style="width:auto"${order.rushPercent == null ? '' : ' checked'} /> Rush: add a surcharge to the price</label>
      <div id="rush-field"${order.rushPercent == null ? ' hidden' : ''}>
        <label for="rush-percent">Rush surcharge, percent of the price</label>
        <input type="number" id="rush-percent" form="wc-form" min="1" max="${escapeHtml(rushPercentMax)}" step="1" value="${escapeHtml(order.rushPercent ?? '')}" style="width:6rem"${order.rushPercent == null ? ' disabled' : ''} />
      </div>
      <p class="muted">The date and the surcharge are set with the price when you click Set &amp; price below, and settled once the client approves.</p>
      ${memoryAnalysisSection(memoryAnalysis, sourceFiles, priceBands, hasClientMemory)}
      <label${needsFileWordCounts || byBand ? '' : ' for="word-count"'}>Word count</label>
      ${
        needsFileWordCounts
          ? perFileForm(order, sourceFiles, suggestedFileWordCounts)
          : byBand
            ? bandForm(order, priceBands, bandWords, memoryAnalysis?.suggested ?? null)
            : `<form id="wc-form" style="display:flex; gap:0.5rem; align-items:end">
        <input id="word-count" type="number" name="wordCount" min="0" value="${order.wordCount ?? suggestedWordCount ?? ''}" style="width:8rem" />
        <button type="submit" style="margin-top:0">Set &amp; price</button>
      </form>
      <p class="muted">${
        order.wordCount == null && suggestedWordCount != null
          ? order.previousOrderId == null
            ? 'Pre-filled from the uploads’ counts. An estimate: check it, then confirm to price.'
            : 'Pre-filled from the words in new or changed sentences. An estimate: a reflowed paragraph reads as changed, so check it against the files, then confirm to price.'
          : order.wordCount == null
            ? 'No automatic count for these files. Count them and enter it.'
            : ''
      }</p>`
      }
      <p>Price: <strong>${money(order.price)}</strong>${termsLine(order) === '' ? '' : ` (${termsLine(order)})`}
        ${order.price == null ? '' : '<button class="secondary" id="quote" type="button">Quote</button>'}</p>
      <p class="error" role="alert" id="wc-error"></p>
    </div>

    <div class="card">
      <label for="due-at">Due date (yours; the client does not see it)</label>
      <form id="due-form" style="display:flex; gap:0.5rem; align-items:end">
        <input type="date" id="due-at" name="dueAt" value="${escapeHtml(order.dueAt ?? '')}" style="width:12rem" />
        <button type="submit" style="margin-top:0">Save</button>
        ${order.dueAt == null ? '' : '<button type="button" class="secondary" id="due-clear" style="margin-top:0">Clear</button>'}
      </form>
      <p class="error" role="alert" id="due-error"></p>
    </div>

    <div class="card">
      <label>Status</label>
      ${
        // Approving here records the client's consent for them (portal-v0-spec.md §2a), so it
        // says how they gave it and to which price; the server refuses it without.
        order.status === 'submitted' && order.price != null
          ? `<label for="approval-how">How the client approved the price of ${money(order.price)} (needed to mark it approved)</label>
      <input id="approval-how" type="text" maxlength="500" placeholder="by email, 21 November" />`
          : ''
      }
      <div id="status-buttons" role="group" aria-label="Status"></div>
      <p class="error" role="alert" id="status-error"></p>
    </div>

    <h2>Source files</h2>
    <table>
      <tr><th>Filename</th><th>Type</th><th>Size</th><th>Words (est.)</th>${order.previousOrderId == null ? '' : '<th>Changed (est.)</th>'}<th></th></tr>
      ${fileRows(sourceFiles, (f) => `/api/admin/orders/${order.id}/source-files/${f.id}`, true, order.previousOrderId != null)}
    </table>

    <h2>Deliver final files</h2>
    <form id="deliver-form">
      <input type="file" aria-label="Final files to deliver" name="files" multiple />
      <label><input type="checkbox" name="markDelivered" style="width:auto" /> Mark order delivered (${deliveredNote})</label>
      <button type="submit">Upload</button>
      <p class="error" role="alert" id="deliver-error"></p>
    </form>
    <table>
      <tr><th>Filename</th><th>Type</th><th>Size</th><th></th></tr>
      ${fileRows(deliveredFiles, (f) => `/api/admin/orders/${order.id}/delivered-files/${f.id}`)}
    </table>

    <h2>History</h2>
    <table>
      <tr><th>When</th><th>From</th><th>To</th><th>Note</th></tr>
      ${events.map((e) => `<tr><td>${escapeHtml(e.createdAt)}</td><td>${escapeHtml(e.fromStatus ?? '—')}</td><td>${escapeHtml(e.toStatus)}</td><td>${escapeHtml(e.note ?? '')}</td></tr>`).join('')}
    </table>
  `;

  app.querySelector('#back').addEventListener('click', renderOrderList);
  app.querySelector('#quote')?.addEventListener('click', () => openQuote(order.id));
  const saveDue = async (dueAt) => {
    try {
      await api(`/api/admin/orders/${id}/due`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dueAt }),
      });
      renderOrderDetail(id);
    } catch (err) {
      app.querySelector('#due-error').textContent = err.message;
    }
  };
  app.querySelector('#due-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const value = e.target.dueAt.value;
    void saveDue(value === '' ? null : value);
  });
  app.querySelector('#due-clear')?.addEventListener('click', () => saveDue(null));
  app.querySelector('#previous-order')?.addEventListener('click', (e) => {
    e.preventDefault();
    renderOrderDetail(order.previousOrderId);
  });

  app.querySelectorAll('[data-download]').forEach((btn) => {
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

  const statusButtons = app.querySelector('#status-buttons');
  const next = NEXT_STATUSES[order.status] || [];
  statusButtons.innerHTML = next.length
    ? next
        .map(
          (s) =>
            `<button data-status="${escapeHtml(s)}" style="margin-right:0.5rem">${escapeHtml(s)}</button>`,
        )
        .join('')
    : `<span class="muted">${escapeHtml(NO_MOVE[order.status] ?? 'terminal status')}</span>`;
  statusButtons.querySelectorAll('[data-status]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const errorEl = app.querySelector('#status-error');
      errorEl.textContent = '';
      const status = btn.dataset.status;
      // An approval carries how the client gave it and the price this page showed, as the
      // client's own approval carries the price theirs showed.
      const approval =
        status === 'approved'
          ? approvalPayload(order, app.querySelector('#approval-how')?.value ?? '')
          : {};
      try {
        await api(`/api/admin/orders/${id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status, ...approval }),
        });
        renderOrderDetail(id);
      } catch (err) {
        errorEl.textContent = err.message;
      }
    });
  });

  // Marking an order rush pre-fills the portal's default (§2b), and never overwrites a value
  // the admin already typed.
  const rushBox = app.querySelector('#rush');
  const rushPercentInput = app.querySelector('#rush-percent');
  rushBox.addEventListener('change', () => {
    app.querySelector('#rush-field').hidden = !rushBox.checked;
    // Disabled as well as hidden: the browser still validates a hidden field, so a bad
    // percentage left behind would block an ordinary pricing it cannot even show.
    rushPercentInput.disabled = !rushBox.checked;
    if (rushBox.checked && rushPercentInput.value === '' && defaultRushPercent != null) {
      rushPercentInput.value = String(defaultRushPercent);
    }
  });

  app.querySelector('#memory-analysis')?.addEventListener('click', async () => {
    const errorEl = app.querySelector('#wc-error');
    errorEl.textContent = '';
    try {
      await api(`/api/admin/orders/${id}/memory-analysis`, { method: 'POST' });
      renderOrderDetail(id);
    } catch (err) {
      errorEl.textContent = err.message;
    }
  });

  app.querySelector('#wc-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errorEl = app.querySelector('#wc-error');
    errorEl.textContent = '';
    const terms = pricingTerms(
      app.querySelector('#delivery-date').value,
      rushBox.checked,
      rushPercentInput.value,
      rushPercentMax,
    );
    if (terms.error) {
      errorEl.textContent = terms.error;
      return;
    }
    let payload;
    if (needsFileWordCounts) {
      // A blank is not a zero: a file nobody counted must stop the price (§4b).
      const fileWordCounts = {};
      for (const input of e.target.querySelectorAll('[data-file-id]')) {
        if (input.value.trim() === '') {
          errorEl.textContent = 'Enter a word count for every file.';
          return;
        }
        fileWordCounts[input.dataset.fileId] = Number(input.value);
      }
      payload = { fileWordCounts };
    } else if (byBand) {
      // A blank is not a zero here either: a band nobody filled must stop the price.
      const byTarget = {};
      for (const input of e.target.querySelectorAll('[data-band]')) {
        if (input.value.trim() === '') {
          errorEl.textContent = 'Enter the words of every band, 0 where there are none.';
          return;
        }
        (byTarget[input.dataset.tgt] ??= {})[input.dataset.band] = Number(input.value);
      }
      payload = { bandWords: byTarget };
    } else {
      payload = { wordCount: Number(e.target.wordCount.value) };
    }
    // Every pricing states its terms: none given is none, so a price set without them
    // leaves the order with no date and no rush (§2b).
    payload = {
      ...payload,
      deliveryDate: terms.deliveryDate,
      rushPercent: terms.rushPercent,
    };
    try {
      await api(`/api/admin/orders/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      renderOrderDetail(id);
    } catch (err) {
      errorEl.textContent = err.message;
    }
  });

  app.querySelector('#deliver-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const errorEl = app.querySelector('#deliver-error');
    errorEl.textContent = '';
    const data = new FormData();
    for (const file of form.files.files) data.append('files', file, file.name);
    data.append('markDelivered', form.markDelivered.checked ? 'true' : 'false');
    try {
      const res = await fetch(`/api/admin/orders/${id}/deliver`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: data,
      });
      if (!res.ok) throw new Error((await res.json()).error || 'upload failed');
      renderOrderDetail(id);
    } catch (err) {
      errorEl.textContent = err.message;
    }
  });
}

/**
 * An order's client as the admin's lists print it (issue #413): the client's name, escaped, or
 * its number when the list carries no name.
 *
 * @param {{clientId: number, clientName?: string | null}} o an order from an admin list route
 * @returns {string} HTML-safe text
 */
function clientLabel(o) {
  return escapeHtml(o.clientName ?? `client #${o.clientId}`);
}

async function renderOrderList() {
  let orders;
  let clients;
  try {
    [orders, clients] = await Promise.all([
      api('/api/admin/orders'),
      api('/api/admin/clients'),
    ]);
  } catch (err) {
    app.innerHTML = `<p class="error" role="alert">${escapeHtml(err.message)}</p>`;
    return;
  }

  app.innerHTML = `
    ${navHtml('orders')}
    <h2>All orders</h2>
    <table>
      <tr><th>#</th><th>Client</th><th>Languages</th><th>Status</th><th>Words</th><th>Price</th></tr>
      ${
        orders
          .map(
            (o) => `
        <tr data-open="${o.id}" style="cursor:pointer">
          <td>${openOrderButton(o.id)}</td>
          <td>${clientLabel(o)}</td>
          <td>${escapeHtml(o.srcLang)} → ${escapeHtml(o.tgtLangs.join(', '))}</td>
          <td>${statusBadge(o.status)}</td>
          <td>${o.wordCount ?? 'pending'}</td>
          <td>${money(o.price)}</td>
        </tr>`,
          )
          .join('') || '<tr><td colspan="6" class="muted">No orders yet.</td></tr>'
      }
    </table>

    <h2>Enter an order for a client</h2>
    <p class="muted">For a request that reached you by email. The order is recorded as entered by you, and the client is not emailed: it appears at their link like any other.</p>
    ${
      clients.length === 0
        ? '<p class="muted">Add a client first.</p>'
        : `<form id="enter-form" class="card">
      <label for="enter-client">Client</label>
      <select id="enter-client" name="clientId" required>
        ${clients.map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('')}
      </select>
      <label for="enter-src">Source language (for example en)</label>
      <input id="enter-src" type="text" name="srcLang" required />
      <label for="enter-tgt">Target languages, separated by commas (for example es, fr)</label>
      <input id="enter-tgt" type="text" name="tgtLangs" required />
      <label for="enter-files">Files</label>
      <input id="enter-files" type="file" name="files" multiple required />
      <label for="enter-date">Delivery date the client asked for (optional)</label>
      <input id="enter-date" type="date" name="requestedDate" style="width:12rem" />
      <label for="enter-notes">Note (optional)</label>
      <textarea id="enter-notes" name="notes" rows="2"></textarea>
      <button type="submit">Enter order</button>
      <p class="error" role="alert" id="enter-error"></p>
    </form>`
    }
  `;
  app.querySelectorAll('[data-open]').forEach((row) => {
    row.addEventListener('click', () => renderOrderDetail(row.dataset.open));
  });
  app.querySelector('#enter-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const errorEl = app.querySelector('#enter-error');
    errorEl.textContent = '';
    const data = new FormData();
    data.append('clientId', form.clientId.value);
    data.append('srcLang', form.srcLang.value.trim());
    for (const lang of form.tgtLangs.value.split(',')) {
      if (lang.trim() !== '') data.append('tgtLangs', lang.trim());
    }
    if (form.notes.value.trim() !== '') data.append('notes', form.notes.value.trim());
    if (form.requestedDate.value !== '')
      data.append('requestedDate', form.requestedDate.value);
    for (const file of form.files.files) data.append('files', file, file.name);
    try {
      // `api` sets the session header and reads the error; the browser sets the form's type.
      const made = await api('/api/admin/orders', { method: 'POST', body: data });
      renderOrderDetail(made.order.id);
    } catch (err) {
      errorEl.textContent = err.message;
    }
  });
  wireNav();
}

/**
 * The order's number as a button (issue #392, the accessibility audit): a row that opens on a
 * click alone cannot be opened from the keyboard, so the number is a real control. Its click
 * bubbles to the row, which keeps the one handler and stays clickable anywhere.
 */
function openOrderButton(id) {
  return `<button type="button" class="rowlink" aria-label="Open order ${id}">${id}</button>`;
}

/**
 * Open orders by the translator's own due date (issue #179, solo-translator-spec.md D5): overdue,
 * today, later, then those with no date, so none is forgotten for lacking one.
 */
async function renderDeadlines() {
  let agenda;
  try {
    agenda = await api(`/api/admin/deadlines?today=${encodeURIComponent(localToday())}`);
  } catch (err) {
    app.innerHTML = `<p class="error" role="alert">${escapeHtml(err.message)}</p>`;
    return;
  }
  const group = (title, orders, cls = '') =>
    orders.length === 0
      ? ''
      : `<h3 class="${cls}">${title} (${orders.length})</h3>
    <table>
      <tr><th>Due</th><th>#</th><th>Client</th><th>Languages</th><th>Status</th></tr>
      ${orders
        .map(
          (o) => `
        <tr data-open="${o.id}" style="cursor:pointer">
          <td>${escapeHtml(o.dueAt ?? '—')}</td>
          <td>${openOrderButton(o.id)}</td>
          <td>${clientLabel(o)}</td>
          <td>${escapeHtml(o.srcLang)} → ${escapeHtml(o.tgtLangs.join(', '))}</td>
          <td>${statusBadge(o.status)}</td>
        </tr>`,
        )
        .join('')}
    </table>`;
  const empty =
    agenda.overdue.length +
      agenda.today.length +
      agenda.later.length +
      agenda.undated.length ===
    0;
  app.innerHTML = `
    ${navHtml('deadlines')}
    <h2>Deadlines</h2>
    <p class="muted">Open orders by the due date you set on each. Clients never see these dates.</p>
    ${empty ? '<p class="muted">No open orders.</p>' : ''}
    ${group('Overdue', agenda.overdue, 'error')}
    ${group('Due today', agenda.today)}
    ${group('Later', agenda.later)}
    ${group('No due date', agenda.undated)}
  `;
  app.querySelectorAll('[data-open]').forEach((row) => {
    row.addEventListener('click', () => renderOrderDetail(row.dataset.open));
  });
  wireNav();
}

/** The navigation bar every list screen shares, with the log-out button. */
function navHtml(active) {
  const tab = (id, label) =>
    `<button class="${active === id ? '' : 'secondary'}" data-nav="${id}">${label}</button>`;
  return `<div style="margin-bottom:1rem">
    ${tab('orders', 'Orders')} ${tab('deadlines', 'Deadlines')} ${tab('clients', 'Clients')} ${tab('rates', 'Rates')} ${tab('webhooks', 'Webhooks')}
    <button class="secondary" id="logout" style="float:right">Log out</button>
  </div>`;
}

/** Makes the bar `navHtml` drew work. Call it after setting `app.innerHTML`. */
function wireNav() {
  const screens = {
    orders: renderOrderList,
    deadlines: renderDeadlines,
    clients: renderClients,
    rates: renderRates,
    webhooks: renderWebhooks,
  };
  app.querySelectorAll('[data-nav]').forEach((btn) => {
    btn.addEventListener('click', () => screens[btn.dataset.nav]());
  });
  app.querySelector('#logout').addEventListener('click', async () => {
    await fetch('/api/admin/logout', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    }).catch(() => {});
    sessionStorage.removeItem('portal_admin_token');
    token = null;
    renderLogin();
  });
}

/** A client's private link: the page's own address and the client's token (portal-v0-spec.md §9b). */
function clientLink(client) {
  return `${location.origin}/client.html#token=${encodeURIComponent(client.accessToken)}`;
}

async function postJson(path, body) {
  return api(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

/** Clients: who can use the portal, and each one's private link. `justMade` is a client just added. */
async function renderClients(justMade) {
  let clients;
  try {
    clients = await api('/api/admin/clients');
  } catch (err) {
    app.innerHTML = `<p class="error" role="alert">${escapeHtml(err.message)}</p>`;
    return;
  }
  app.innerHTML = `
    ${navHtml('clients')}
    <h2>Clients</h2>
    ${
      justMade
        ? `<div class="card">
        <strong>${escapeHtml(justMade.name)}</strong> was added. Send them this private link. It is
        their only credential, so send it only to them.
        <input readonly id="new-link" value="${escapeHtml(clientLink(justMade))}" style="width:100%; margin-top:0.5rem" />
      </div>`
        : ''
    }
    <table>
      <tr><th>#</th><th>Name</th><th>Email</th><th>Private link</th><th>Link</th><th>Rates</th><th>Plan</th><th>Contacts</th></tr>
      ${
        clients
          .map(
            (c) => `<tr>
          <td>${c.id}</td>
          <td>${escapeHtml(c.name)}</td>
          <td>${escapeHtml(c.email)}</td>
          <td><button class="secondary" data-copy="${c.id}">Copy link</button></td>
          <td><button class="secondary" data-link-switch="${c.id}" data-enabled="${c.linkEnabled === false ? 'false' : 'true'}">${c.linkEnabled === false ? 'Off, turn on' : 'On, turn off'}</button></td>
          <td><button class="secondary" data-client-rates="${c.id}">Rates</button></td>
          <td><button class="secondary" data-client-plans="${c.id}">Plan</button></td>
          <td><button class="secondary" data-client-contacts="${c.id}">Contacts</button></td>
        </tr>`,
          )
          .join('') || '<tr><td colspan="8" class="muted">No clients yet.</td></tr>'
      }
    </table>

    <h3>Add a client</h3>
    <form id="new-client" class="card" style="max-width:28rem">
      <label>Name<input name="name" required maxlength="200" /></label>
      <label>Email<input type="email" name="email" required maxlength="254" /></label>
      <button type="submit">Add client</button>
      <p class="error" role="alert" id="client-error"></p>
    </form>
  `;
  wireNav();
  const newLink = app.querySelector('#new-link');
  if (newLink) newLink.addEventListener('focus', () => newLink.select());
  app.querySelectorAll('[data-copy]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const client = clients.find((c) => String(c.id) === btn.dataset.copy);
      const link = clientLink(client);
      try {
        await navigator.clipboard.writeText(link);
        btn.textContent = 'Copied';
      } catch {
        // No clipboard (an insecure context, a denied permission): show it to copy by hand.
        window.prompt("Copy this client's private link:", link);
      }
    });
  });
  // The private link on or off (issue #342): off is refused until a contact of the client can sign in.
  app.querySelectorAll('[data-link-switch]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await postJson(
          `/api/admin/clients/${encodeURIComponent(btn.dataset.linkSwitch)}/link`,
          {
            enabled: btn.dataset.enabled !== 'true',
          },
        );
        renderClients();
      } catch (err) {
        window.alert(err.message);
      }
    });
  });
  app.querySelectorAll('[data-client-contacts]').forEach((btn) => {
    btn.addEventListener('click', () =>
      renderContacts(clients.find((c) => String(c.id) === btn.dataset.clientContacts)),
    );
  });
  app.querySelectorAll('[data-client-plans]').forEach((btn) => {
    btn.addEventListener('click', () =>
      renderPlans(clients.find((c) => String(c.id) === btn.dataset.clientPlans)),
    );
  });
  app.querySelectorAll('[data-client-rates]').forEach((btn) => {
    btn.addEventListener('click', () =>
      renderRates(clients.find((c) => String(c.id) === btn.dataset.clientRates)),
    );
  });
  app.querySelector('#new-client').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errorEl = app.querySelector('#client-error');
    errorEl.textContent = '';
    try {
      const created = await postJson('/api/admin/clients', {
        name: e.target.name.value,
        email: e.target.email.value,
      });
      renderClients(created);
    } catch (err) {
      errorEl.textContent = err.message;
    }
  });
}

/**
 * Rates: the language pairs a client can order, and what each costs. Saving a pair that exists
 * updates it. With a `client`, the screen is that client's own rates (issue #331): the rates it is
 * priced at, which of them are its own, a form to set one, and a way back to the default.
 */
async function renderRates(client) {
  const base = client
    ? `/api/admin/clients/${encodeURIComponent(client.id)}/rates`
    : '/api/admin/rates';
  let rates;
  let own = [];
  // The portal's default rush percentage (issue #160, §2b): the portal's, so shown with the
  // default rates and never on a client's own.
  let rush = null;
  // The match bands a rate may price at a share of the rate (issue #159, §4c): the server's list.
  let bands = [];
  try {
    bands = (await api('/api/admin/price-bands')).filter((b) => b.discountable);
    const answer = await api(base);
    rates = client ? answer.effective : answer;
    if (client) own = answer.own;
    else rush = await api('/api/admin/rush');
  } catch (err) {
    app.innerHTML = `<p class="error" role="alert">${escapeHtml(err.message)}</p>`;
    return;
  }
  const isOwn = (r) =>
    own.some((o) => o.srcLang === r.srcLang && o.tgtLang === r.tgtLang);
  // A rate's band percentages in a few words; a band with none is the full rate.
  const bandSummary = (r) => {
    const set = bands.filter((b) => r.bandPercents?.[b.band] !== undefined);
    return set.length === 0
      ? 'Full rate'
      : set.map((b) => `${b.label}: ${r.bandPercents[b.band]}%`).join('; ');
  };
  app.innerHTML = `
    ${navHtml(client ? 'clients' : 'rates')}
    <h2>${client ? `Rates for ${escapeHtml(client.name)}` : 'Rates'}</h2>
    <p class="muted">${
      client
        ? 'This client is priced at its own rate where it has one, and at the default rate otherwise. A pair with only an own rate can be ordered by this client alone.'
        : 'The default rates. A client can order only the language pairs listed here or among its own rates (Clients, then Rates).'
    }</p>
    <table>
      <tr><th>From</th><th>To</th><th>Per word</th><th>Minimum price</th><th>Minimum words per file</th><th>Match bands</th>${client ? '<th>Rate</th>' : ''}</tr>
      ${
        rates
          .map(
            (r) => `<tr>
          <td>${escapeHtml(r.srcLang)}</td>
          <td>${escapeHtml(r.tgtLang)}</td>
          <td>${escapeHtml(money(r.ratePerWord, 4))}</td>
          <td>${escapeHtml(money(r.minimumPrice))}</td>
          <td>${escapeHtml(r.minWordsPerFile ?? 0)}</td>
          <td>${escapeHtml(bandSummary(r))}</td>
          ${
            client
              ? isOwn(r)
                ? `<td>Own <button class="secondary" data-remove-src="${escapeHtml(r.srcLang)}" data-remove-tgt="${escapeHtml(r.tgtLang)}">Use default</button></td>`
                : '<td class="muted">Default</td>'
              : ''
          }
        </tr>`,
          )
          .join('') ||
        `<tr><td colspan="${client ? 7 : 6}" class="muted">No rates yet.</td></tr>`
      }
    </table>

    <h3>${client ? 'Set an own rate for this client' : 'Add or change a rate'}</h3>
    <form id="new-rate" class="card" style="max-width:28rem">
      <label>From (language code, such as en)<input name="srcLang" required /></label>
      <label>To (language code, such as es or pt-BR)<input name="tgtLang" required /></label>
      <label>Price per word (${escapeHtml(CURRENCY ?? '')})<input type="number" name="ratePerWord" min="0" step="any" required /></label>
      <label>Minimum price for a job (${escapeHtml(CURRENCY ?? '')})<input type="number" name="minimumPrice" min="0" step="any" required /></label>
      <label>Minimum words counted per file (optional, 0 is off)<input type="number" name="minWordsPerFile" min="0" step="1" /></label>
      <fieldset>
        <legend>Price by match band against the client's memory (optional)</legend>
        <p class="muted">A percentage of the price per word for words the client's memory already holds. Leave a band empty for the full rate. A rate with a band set cannot also have a minimum per file.</p>
        ${bands
          .map(
            (b) =>
              `<label>${escapeHtml(b.label)}, percent<input type="number" name="band_${escapeHtml(b.band)}" min="0" max="100" step="1" /></label>`,
          )
          .join('')}
      </fieldset>
      <button type="submit">Save rate</button>
      <p class="error" role="alert" id="rate-error"></p>
    </form>
    ${
      client
        ? ''
        : `<h3>Rush surcharge</h3>
    <form id="rush-form" class="card" style="max-width:28rem">
      <label for="rush-default">Default rush surcharge, percent (optional)</label>
      <input type="number" id="rush-default" name="defaultPercent" min="1" max="${escapeHtml(rush.maxPercent)}" step="1" value="${escapeHtml(rush.defaultPercent ?? '')}" />
      <p class="muted">Pre-filled when you mark an order rush; you can change it for that order. Leave it empty for no default. An order keeps the percentage it was priced with.</p>
      <button type="submit">Save default</button>
      <p class="error" role="alert" id="rush-error"></p>
    </form>`
    }
  `;
  wireNav();
  app.querySelectorAll('[data-remove-src]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await api(
          `${base}/${encodeURIComponent(btn.dataset.removeSrc)}/${encodeURIComponent(btn.dataset.removeTgt)}`,
          { method: 'DELETE' },
        );
        renderRates(client);
      } catch (err) {
        app.querySelector('#rate-error').textContent = err.message;
      }
    });
  });
  app.querySelector('#new-rate').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errorEl = app.querySelector('#rate-error');
    errorEl.textContent = '';
    const f = e.target;
    const body = {
      srcLang: f.srcLang.value,
      tgtLang: f.tgtLang.value,
      ratePerWord: Number(f.ratePerWord.value),
      minimumPrice: Number(f.minimumPrice.value),
    };
    if (f.minWordsPerFile.value !== '')
      body.minWordsPerFile = Number(f.minWordsPerFile.value);
    const bandPercents = {};
    for (const b of bands) {
      const value = f[`band_${b.band}`].value.trim();
      if (value !== '') bandPercents[b.band] = Number(value);
    }
    if (Object.keys(bandPercents).length > 0) body.bandPercents = bandPercents;
    try {
      await postJson(base, body);
      renderRates(client);
    } catch (err) {
      errorEl.textContent = err.message;
    }
  });
  app.querySelector('#rush-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const errorEl = app.querySelector('#rush-error');
    errorEl.textContent = '';
    const text = e.target.defaultPercent.value.trim();
    try {
      await api('/api/admin/rush', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ defaultPercent: text === '' ? null : Number(text) }),
      });
      renderRates(client);
    } catch (err) {
      errorEl.textContent = err.message;
    }
  });
}

/**
 * A client's contacts (issue #318): the people at the client who will sign in with Microsoft or
 * Google beside the private link. Signing in is not built yet, so adding one changes nothing for
 * the client today.
 */
/**
 * A client's plans (issue #220, portal-v0-spec.md §10): a monthly word allowance the admin makes
 * and ends, never edits. Each shows its terms and the balance the server replayed; the history
 * downloads as CSV. Every figure here is the server's: the screen subtracts nothing.
 */
async function renderPlans(client) {
  const base = `/api/admin/clients/${encodeURIComponent(client.id)}/plans`;
  let plans;
  try {
    ({ plans } = await api(base));
  } catch (err) {
    app.innerHTML = `<p class="error" role="alert">${escapeHtml(err.message)}</p>`;
    return;
  }
  const words = (n) => Number(n).toLocaleString();
  app.innerHTML = `
    ${navHtml('clients')}
    <h2>Plan for ${escapeHtml(client.name)}</h2>
    <p class="muted">A plan is an allowance of words a month. An approved order draws its words
    from it, oldest month first; covered words cost nothing on the order, because the monthly fee
    is invoiced outside the portal. Words beyond the allowance are priced at the plan's overage
    rate, or its rate. A plan is never edited: to change its terms, end it and make a new one.</p>
    <table>
      <tr><th>#</th><th>From</th><th>Until</th><th>Words a month</th><th>Carry-over</th><th>Rate</th><th>Overage rate</th><th>Available now</th><th></th><th></th></tr>
      ${
        plans
          .map(
            (p) => `<tr>
          <td>${p.id}</td>
          <td>${escapeHtml(p.startsOn)}</td>
          <td>${escapeHtml(p.endsOn)}${p.endedOn ? ' (ended)' : ''}</td>
          <td>${words(p.monthlyWords)}</td>
          <td>${p.carryOverMonths} month(s)</td>
          <td>${escapeHtml(String(p.rate))} ${escapeHtml(p.currency)}</td>
          <td>${p.overageRate === null ? 'the rate' : `${escapeHtml(String(p.overageRate))} ${escapeHtml(p.currency)}`}</td>
          <td>${p.balance.month === null ? '<span class="muted">not in force</span>' : words(p.balance.available)}</td>
          <td><button class="secondary" data-history="${p.id}">History (CSV)</button></td>
          <td>${p.endedOn ? '' : `<button class="secondary" data-end-plan="${p.id}">End</button>`}</td>
        </tr>`,
          )
          .join('') || '<tr><td colspan="10" class="muted">No plan yet.</td></tr>'
      }
    </table>

    <h3>Make a plan</h3>
    <form id="new-plan" class="card" style="max-width:28rem">
      <label>First day (day 1 to 28 of a month)<input type="date" name="startsOn" required /></label>
      <label>Term in months<input type="number" name="months" min="1" max="120" step="1" required /></label>
      <label>Words a month<input type="number" name="monthlyWords" min="1" step="1" required /></label>
      <label>Months unused words carry over<input type="number" name="carryOverMonths" min="0" max="120" step="1" value="0" required /></label>
      <label>Rate per word<input name="rate" inputmode="decimal" placeholder="0.10" required /></label>
      <label>Overage rate per word (empty for the rate)<input name="overageRate" inputmode="decimal" /></label>
      <button type="submit">Make plan</button>
      <p class="error" role="alert" id="plan-error"></p>
    </form>
  `;
  wireNav();
  const errorEl = app.querySelector('#plan-error');
  app.querySelectorAll('[data-history]').forEach((btn) => {
    btn.addEventListener('click', () =>
      downloadFile(
        `${base}/${encodeURIComponent(btn.dataset.history)}/history`,
        `plan-${btn.dataset.history}.csv`,
      ).catch((err) => {
        errorEl.textContent = err.message;
      }),
    );
  });
  app.querySelectorAll('[data-end-plan]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const endedOn = window.prompt(
        'First day the plan is no longer in force (YYYY-MM-DD, tomorrow or later):',
      );
      if (!endedOn) return;
      try {
        await postJson(`${base}/${encodeURIComponent(btn.dataset.endPlan)}/end`, {
          endedOn,
        });
        renderPlans(client);
      } catch (err) {
        errorEl.textContent = err.message;
      }
    });
  });
  app.querySelector('#new-plan').addEventListener('submit', async (e) => {
    e.preventDefault();
    errorEl.textContent = '';
    const f = e.target;
    try {
      await postJson(base, {
        startsOn: f.startsOn.value,
        months: Number(f.months.value),
        monthlyWords: Number(f.monthlyWords.value),
        carryOverMonths: Number(f.carryOverMonths.value),
        rate: f.rate.value.trim(),
        overageRate: f.overageRate.value.trim() || null,
      });
      renderPlans(client);
    } catch (err) {
      errorEl.textContent = err.message;
    }
  });
}

async function renderContacts(client) {
  const base = `/api/admin/clients/${encodeURIComponent(client.id)}/contacts`;
  let contacts;
  try {
    contacts = await api(base);
  } catch (err) {
    app.innerHTML = `<p class="error" role="alert">${escapeHtml(err.message)}</p>`;
    return;
  }
  app.innerHTML = `
    ${navHtml('clients')}
    <h2>Contacts for ${escapeHtml(client.name)}</h2>
    <p class="muted">People at this client who sign in with Microsoft or Google. Each is an email
    address and nothing else. Send each one its sign-in link once: it ties their Microsoft or Google
    account to them, and works one time.</p>
    <table>
      <tr><th>Email</th><th>Added</th><th>Status</th><th></th><th></th></tr>
      ${
        contacts
          .map(
            (c) => `<tr>
          <td>${escapeHtml(c.email)}</td>
          <td>${escapeHtml(new Date(c.createdAt).toLocaleDateString())}</td>
          <td>${c.disabledAt ? 'Disabled' : 'Active'}</td>
          <td><button class="secondary" data-contact="${escapeHtml(c.id)}" data-verb="${c.disabledAt ? 'enable' : 'disable'}">${c.disabledAt ? 'Enable' : 'Disable'}</button></td>
          <td>${c.disabledAt ? '' : `<button class="secondary" data-signin-link="${escapeHtml(c.id)}">Copy sign-in link</button>`}</td>
        </tr>`,
          )
          .join('') || '<tr><td colspan="5" class="muted">No contacts yet.</td></tr>'
      }
    </table>

    <h3>Add a contact</h3>
    <form id="new-contact" class="card" style="max-width:28rem">
      <label>Email<input type="email" name="email" required maxlength="254" /></label>
      <button type="submit">Add contact</button>
      <p class="error" role="alert" id="contact-error"></p>
    </form>
  `;
  wireNav();
  // A one-time link, shown to the admin to pass on and never mailed; a new one replaces the last.
  app.querySelectorAll('[data-signin-link]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        const { token } = await postJson(
          `${base}/${encodeURIComponent(btn.dataset.signinLink)}/signin-link`,
          {},
        );
        const link = `${location.origin}/client.html#contact=${encodeURIComponent(token)}`;
        try {
          await navigator.clipboard.writeText(link);
          btn.textContent = 'Copied';
        } catch {
          window.prompt("Copy this contact's one-time sign-in link:", link);
        }
      } catch (err) {
        app.querySelector('#contact-error').textContent = err.message;
      }
    });
  });
  app.querySelectorAll('[data-contact]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await postJson(
          `${base}/${encodeURIComponent(btn.dataset.contact)}/${btn.dataset.verb}`,
          {},
        );
        renderContacts(client);
      } catch (err) {
        app.querySelector('#contact-error').textContent = err.message;
      }
    });
  });
  app.querySelector('#new-contact').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errorEl = app.querySelector('#contact-error');
    errorEl.textContent = '';
    try {
      await postJson(base, { email: e.target.email.value });
      renderContacts(client);
    } catch (err) {
      errorEl.textContent = err.message;
    }
  });
}

/**
 * Webhooks (issue #425, portal-v0-spec.md §5a): the endpoints this portal tells when an order is
 * placed, priced or moves. The list shows a host and counts, never the secret, which is shown once,
 * just after the endpoint is added (`made`).
 */
async function renderWebhooks(made) {
  let webhooks;
  try {
    ({ webhooks } = await api('/api/admin/webhooks'));
  } catch (err) {
    app.innerHTML = `<p class="error" role="alert">${escapeHtml(err.message)}</p>`;
    return;
  }
  app.innerHTML = `
    ${navHtml('webhooks')}
    <h2>Webhooks</h2>
    <p class="muted">Each endpoint is sent a signed POST when an order is placed, priced or changes
      status. The body holds the order's number and its statuses, never a client, a price, a file or
      a note. Only https is accepted, on port 443 unless the server's operator allows another.</p>
    ${
      made
        ? `<div class="card">
        Endpoint added for <strong>${escapeHtml(made.webhook.host)}</strong>. Its signing secret is
        shown this once; keep it where the receiver can check the <code>X-Tessera-Signature</code> header.
        <label>Signing secret<input readonly id="new-secret" value="${escapeHtml(made.secret)}" style="width:100%; margin-top:0.5rem" /></label>
      </div>`
        : ''
    }
    <table>
      <tr><th>Host</th><th>Added</th><th>Pending</th><th>Delivered</th><th>Failed</th><th>Last answer</th><th></th></tr>
      ${
        webhooks
          .map(
            (w) => `<tr>
          <td>${escapeHtml(w.host)}</td>
          <td>${escapeHtml(w.createdAt.slice(0, 10))}</td>
          <td>${escapeHtml(w.pending)}</td>
          <td>${escapeHtml(w.delivered)}</td>
          <td>${escapeHtml(w.failed)}</td>
          <td>${escapeHtml(w.lastStatus ?? '—')}</td>
          <td><button class="secondary" data-ping="${w.id}">Send a test</button>
            <button class="secondary" data-remove="${w.id}" data-host="${escapeHtml(w.host)}">Remove</button></td>
        </tr>`,
          )
          .join('') || '<tr><td colspan="7" class="muted">No endpoints yet.</td></tr>'
      }
    </table>
    <p class="error" role="alert" id="webhook-list-error"></p>

    <h3>Add an endpoint</h3>
    <form id="new-webhook" class="card" style="max-width:36rem">
      <label>URL<input type="url" name="url" required maxlength="2048" placeholder="https://" /></label>
      <button type="submit">Add endpoint</button>
      <p class="error" role="alert" id="webhook-error"></p>
    </form>
  `;
  wireNav();
  const secret = app.querySelector('#new-secret');
  if (secret) secret.addEventListener('focus', () => secret.select());
  const listError = app.querySelector('#webhook-list-error');
  app.querySelectorAll('[data-ping]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      listError.textContent = '';
      try {
        await postJson(
          `/api/admin/webhooks/${encodeURIComponent(btn.dataset.ping)}/ping`,
          {},
        );
        btn.textContent = 'Test queued';
      } catch (err) {
        listError.textContent = err.message;
      }
    });
  });
  app.querySelectorAll('[data-remove]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!window.confirm(`Remove the endpoint for ${btn.dataset.host}?`)) return;
      listError.textContent = '';
      try {
        await api(`/api/admin/webhooks/${encodeURIComponent(btn.dataset.remove)}`, {
          method: 'DELETE',
        });
        renderWebhooks();
      } catch (err) {
        listError.textContent = err.message;
      }
    });
  });
  app.querySelector('#new-webhook').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errorEl = app.querySelector('#webhook-error');
    errorEl.textContent = '';
    try {
      renderWebhooks(await postJson('/api/admin/webhooks', { url: e.target.url.value }));
    } catch (err) {
      errorEl.textContent = err.message;
    }
  });
}

if (token) {
  renderOrderList();
} else {
  renderLogin();
}
