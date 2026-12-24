// share.js — the 🔗 Invite button and modal: public link (copy + QR code) and LAN links.
// Data comes from GET /api/share; QR codes from GET /api/share/qr.svg?u=<link>.

const POLL_MS = 4000;

function h(tag, attrs = {}, ...children) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else n.setAttribute(k, v);
  }
  for (const c of children) if (c != null) n.append(c);
  return n;
}

async function copyText(text, input) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* fall back below */ }
  try {
    const field = input || h('textarea', { readonly: '' });
    if (!input) { field.value = text; field.style.position = 'fixed'; field.style.opacity = '0'; document.body.append(field); }
    field.focus();
    field.select();
    field.setSelectionRange?.(0, text.length);
    const ok = document.execCommand('copy');
    if (!input) field.remove();
    return ok;
  } catch {
    return false;
  }
}

/** Adds the Invite button to the top bar and builds the modal. `ui` is the UI instance (for toasts). */
export function initShare({ ui } = {}) {
  const toast = (msg, type = 'info', ms = 2500) => ui?.toast ? ui.toast(msg, type, ms) : console.log(msg);

  // ---- button (inserted before the help button) ----
  const btn = h('button', { id: 'btn-share', class: 'btn icon', type: 'button', title: 'Invite friends: get a link to share' }, '🔗');
  const topbar = document.getElementById('topbar');
  const help = document.getElementById('btn-help');
  if (topbar) (help && help.parentElement === topbar) ? topbar.insertBefore(btn, help) : topbar.append(btn);

  // ---- modal ----
  const closeBtn = h('button', { class: 'btn icon close', type: 'button', title: 'Close' }, '✕');
  const linkInput = h('input', { id: 'share-link', class: 'share-link', type: 'text', readonly: '', spellcheck: 'false', 'aria-label': 'Public link' });
  const copyBtn = h('button', { id: 'share-copy', class: 'btn primary', type: 'button' }, 'Copy');
  const kindNote = h('p', { class: 'share-note' });
  const qrImg = h('img', { id: 'share-qr', class: 'share-qr', alt: 'QR code for the link', width: '180', height: '180' });
  const qrCaption = h('p', { class: 'share-note share-qr-caption', text: 'Scan with a phone camera' });
  const qrBox = h('div', { class: 'share-qr-box' }, qrImg, qrCaption);
  const publicBox = h('div', { class: 'share-public' },
    h('div', { class: 'share-row' }, linkInput, copyBtn), kindNote, qrBox);
  const noPublic = h('div', { class: 'share-none hidden' });
  noPublic.innerHTML =
    '<p><b>No public link yet.</b> To invite friends who are not on your Wi-Fi, stop the server and start it with:</p>' +
    '<pre class="share-cmd">npm run share</pre>' +
    '<p class="share-note">That creates a free Cloudflare link (needs <code>cloudflared</code>; see docs/SHARING.md) and copies it for you. ' +
    'For a link that never changes, see the Tailscale Funnel section in docs/SHARING.md.</p>';
  const lanList = h('ul', { class: 'share-lan asset-list' });
  const body = h('div', { class: 'panel-body share-body' },
    h('p', { class: 'share-intro', text: 'Friends on your Wi-Fi can use the LAN link; friends elsewhere use the public link.' }),
    h('h3', { text: 'Public link' }), publicBox, noPublic,
    h('h3', { text: 'LAN links (same Wi-Fi)' }), lanList);
  const modal = h('section', { id: 'share', class: 'glass panel modal hidden', role: 'dialog', 'aria-label': 'Invite friends' },
    h('header', { class: 'panel-head' }, h('span', { text: '🔗 Invite friends' }), closeBtn), body);
  (document.getElementById('hud') || document.body).append(modal);

  let timer = null;
  let last = '';

  function lanItem(url) {
    const li = h('li');
    const name = h('span', { class: 'aname', text: url });
    const b = h('button', { class: 'btn small', type: 'button' }, 'Copy');
    b.addEventListener('click', async () => toast(await copyText(url) ? 'LAN link copied' : 'Copy failed — select the link and copy it', 'info', 1800));
    li.append(name, b);
    return li;
  }

  function render(info) {
    const key = JSON.stringify(info);
    if (key === last) return;
    last = key;
    const pub = info && info.public;
    publicBox.classList.toggle('hidden', !pub);
    noPublic.classList.toggle('hidden', !!pub);
    if (pub) {
      linkInput.value = pub;
      kindNote.textContent = info.kind === 'quick-tunnel'
        ? 'Works from anywhere. This link changes when the host restarts the server.'
        : 'Works from anywhere. This is the host\u2019s permanent link.';
      qrImg.src = '/api/share/qr.svg?u=' + encodeURIComponent(pub);
    } else {
      qrImg.removeAttribute('src');
    }
    lanList.replaceChildren();
    const lan = (info && info.lan) || [];
    if (!lan.length) lanList.append(h('li', { class: 'share-note', text: 'No LAN address found.' }));
    for (const u of lan) lanList.append(lanItem(u));
  }

  async function refresh() {
    try {
      const r = await fetch('/api/share', { cache: 'no-store' });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      render(await r.json());
    } catch (e) {
      if (!last) render({ public: null, lan: [], kind: null });
    }
  }

  function open() {
    // Close the other modals so they don't stack.
    document.querySelectorAll('#hud .modal').forEach((m) => { if (m !== modal) m.classList.add('hidden'); });
    modal.classList.remove('hidden');
    if (document.pointerLockElement) document.exitPointerLock?.();
    refresh();
    clearInterval(timer);
    timer = setInterval(refresh, POLL_MS);
  }
  function close() {
    modal.classList.add('hidden');
    clearInterval(timer);
    timer = null;
  }
  const isOpen = () => !modal.classList.contains('hidden');

  btn.addEventListener('click', () => (isOpen() ? close() : open()));
  closeBtn.addEventListener('click', close);
  linkInput.addEventListener('focus', () => linkInput.select());
  copyBtn.addEventListener('click', async () => {
    const ok = await copyText(linkInput.value, linkInput);
    copyBtn.textContent = ok ? 'Copied!' : 'Copy failed';
    setTimeout(() => { copyBtn.textContent = 'Copy'; }, 1500);
    toast(ok ? 'Link copied — paste it to your friends' : 'Copy failed — select the link and copy it', ok ? 'info' : 'warn', 2200);
  });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && isOpen()) close();
  });
  // Stop polling if something else hides the modal (e.g. another panel).
  new MutationObserver(() => { if (!isOpen() && timer) { clearInterval(timer); timer = null; } })
    .observe(modal, { attributes: true, attributeFilter: ['class'] });

  return { open, close, refresh };
}
