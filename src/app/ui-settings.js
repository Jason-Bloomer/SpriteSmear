// Builds settings panels from the schema. Every control reads/writes a dotted key on the settings object.
import { getPath, setPath, coerce, defaultSettings } from '../core/settings.js';

const DEFAULTS = defaultSettings();

function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false) e.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids) if (kid) e.append(kid);
  return e;
}

function fmt(field, v) {
  if (field.type === 'range') {
    const step = field.step || 1;
    const dec = step >= 1 ? 0 : Math.min(3, String(step).split('.')[1]?.length || 2);
    return Number(v).toFixed(dec);
  }
  return String(v);
}

/**
 * Build collapsible sections into `container`.
 * get(): current settings; set(key, value): apply a change (caller re-renders/reprocesses).
 * Returns { refresh() } to sync controls after external changes (presets, loading).
 */
export function buildSections(container, sections, { get, set, resetSection, storageKey }) {
  container.innerHTML = '';
  const controls = [];
  const sectionEls = [];
  const openState = (() => { try { return JSON.parse(localStorage.getItem(storageKey) || '{}'); } catch { return {}; } })();
  const saveOpen = () => { try { localStorage.setItem(storageKey, JSON.stringify(openState)); } catch { /* storage unavailable */ } };

  for (const sec of sections) {
    const details = el('details', { class: 'section' + (sec.quick ? ' quick' : ''), 'data-id': sec.id });
    details.open = openState[sec.id] ?? sec.open;
    details.addEventListener('toggle', () => { openState[sec.id] = details.open; saveOpen(); });
    const summary = el('summary', { title: sec.help });
    if (sec.toggleKey) {
      const sw = el('label', { class: 'switch', title: 'Turn this effect on or off', onclick: e => e.stopPropagation() });
      const cb = el('input', { type: 'checkbox' });
      cb.addEventListener('change', () => set(sec.toggleKey, cb.checked));
      sw.append(cb, el('span'));
      summary.append(sw);
      controls.push({ key: sec.toggleKey, field: { type: 'toggle' }, sync: v => { cb.checked = v; details.classList.toggle('off', !v); } });
    }
    summary.append(el('span', { class: 'sec-title', text: sec.title }));
    if (resetSection) {
      summary.append(el('button', {
        class: 'reset', title: `Reset ${sec.title} to defaults`, text: '↺',
        onclick: e => { e.preventDefault(); e.stopPropagation(); resetSection(sec); },
      }));
    }
    summary.append(el('span', { class: 'chev', text: '▶' }));
    details.append(summary);

    const body = el('div', { class: 'section-body' });
    if (sec.help) body.append(el('p', { class: 'section-help', text: sec.help }));
    let hasAdv = false;
    for (const f of sec.fields) {
      if (f.hidden) continue;
      if (f.advanced) hasAdv = true;
      body.append(buildField(f));
    }
    if (hasAdv) {
      const btn = el('button', { class: 'adv-toggle', type: 'button', text: 'Show advanced ▾' });
      btn.addEventListener('click', () => {
        const on = details.classList.toggle('show-adv');
        btn.textContent = on ? 'Hide advanced ▴' : 'Show advanced ▾';
      });
      body.append(btn);
    }
    details.append(body);
    container.append(details);
    sectionEls.push({ sec, details });
  }

  function buildField(f) {
    const row = el('div', { class: 'field' + (f.advanced ? ' adv' : ''), 'data-key': f.key });
    const id = 'f-' + f.key.replace(/\./g, '-');
    const label = el('label', { for: id, title: f.help, text: f.label });
    const ctl = el('div', { class: 'ctl' });
    let sync;
    const commit = v => set(f.key, coerce(f, v));

    switch (f.type) {
      case 'range': {
        const r = el('input', { type: 'range', id, min: f.min, max: f.max, step: f.step || 1, title: f.help });
        const n = el('input', { type: 'number', class: 'num', min: f.min, max: f.max, step: f.step || 1, 'aria-label': f.label });
        r.addEventListener('input', () => { n.value = fmt(f, r.value); commit(r.value); });
        n.addEventListener('change', () => commit(n.value));
        ctl.append(r, n);
        sync = v => { r.value = v; if (document.activeElement !== n) n.value = fmt(f, v); };
        break;
      }
      case 'int': {
        const n = el('input', { type: 'number', id, min: f.min, max: f.max, step: 1, title: f.help });
        n.addEventListener('change', () => commit(n.value));
        n.addEventListener('input', () => { if (n.value !== '' && Number.isFinite(+n.value)) commit(n.value); });
        ctl.append(n);
        sync = v => { if (document.activeElement !== n) n.value = v; };
        break;
      }
      case 'select': {
        const s = el('select', { id, title: f.help });
        for (const o of f.options) s.append(el('option', { value: o.value, text: o.label }));
        s.addEventListener('change', () => commit(s.value));
        ctl.append(s);
        sync = v => { s.value = v; };
        break;
      }
      case 'toggle': {
        const sw = el('label', { class: 'switch' });
        const cb = el('input', { type: 'checkbox', id });
        cb.addEventListener('change', () => commit(cb.checked));
        sw.append(cb, el('span'));
        ctl.append(sw);
        sync = v => { cb.checked = !!v; };
        break;
      }
      case 'color': {
        ctl.classList.add('color-ctl');
        const c = el('input', { type: 'color', id, title: f.help });
        const t = el('input', { type: 'text', 'aria-label': f.label + ' hex', spellcheck: 'false' });
        c.addEventListener('input', () => { t.value = c.value; commit(c.value); });
        t.addEventListener('change', () => commit(t.value));
        ctl.append(c, t);
        sync = v => { c.value = v; if (document.activeElement !== t) t.value = v; };
        break;
      }
    }
    if (f.unit) ctl.append(el('span', { class: 'unit', text: f.unit }));
    row.append(label, ctl, el('div', { class: 'help', text: f.help }));
    controls.push({ key: f.key, field: f, row, sync });
    return row;
  }

  function refresh() {
    const s = get();
    for (const c of controls) {
      const v = getPath(s, c.key);
      c.sync(v);
      if (c.row) {
        if (c.field.showIf) c.row.style.display = c.field.showIf(s) ? '' : 'none';
        c.row.classList.toggle('changed', !c.key.startsWith('input.') && v !== getPath(DEFAULTS, c.key));
      }
    }
  }

  refresh();
  return { refresh, sectionEls };
}

export { el };
