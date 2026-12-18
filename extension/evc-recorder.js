// Runs in eVisionCare's own page (not the extension's sandbox), to see the
// requests the eVisionCare screens make to their server (*.api.2on-myevc.com/ws).
//
// For setting up the portal <-> eVisionCare integration only. It keeps the
// SHAPE of each call: method, address with every id / date / name removed,
// and the field NAMES with the TYPE of each value ("string", "number", ...).
// No values ever leave this page: not names, ids, dates or notes.
// The extension's content script stores the shapes only while "Record" is
// on in the popup (off by default), and the popup can copy them.
(function () {
  'use strict';
  if (window.__mecEvcRecorder) return;
  window.__mecEvcRecorder = true;

  const API = /^https:\/\/[a-z0-9-]+\.api\.2on-myevc\.com\/ws(\/[^?#]*)?(\?[^#]*)?/i;

  /** "/appointment/dashboardappointmentsbetween/2026-12-18/and/2026-12-18" -> ".../:date/and/:date".
   * The first two parts are the service and the call ("appointment", "patientnotes");
   * anything after them that isn't a plain word (ids, dates, names) becomes ":x". */
  function cleanPath(path, query) {
    const parts = String(path || '/').split('/').filter(Boolean).map((seg, i) => {
      if (/^\d{4}-\d{2}-\d{2}/.test(seg)) return ':date';
      if (/^\d+$/.test(seg)) return ':n';
      if (i < 2 && /^[A-Za-z_]{1,60}$/.test(seg)) return seg;
      return /^(and|to|between|from|by)$/i.test(seg) ? seg : ':x';
    });
    const keys = query ? [...new URLSearchParams(query.slice(1)).keys()].filter((k) => /^[A-Za-z_]{1,40}$/.test(k)) : [];
    return `/${parts.join('/')}${keys.length ? `?${keys.map((k) => `${k}=`).join('&')}` : ''}`;
  }

  /** The shape of a value: field names and types, never values. */
  function shape(v, depth = 0) {
    if (Array.isArray(v)) return v.length ? [shape(v.find((x) => x != null) ?? v[0], depth + 1)] : [];
    if (v && typeof v === 'object') {
      if (depth > 5) return '{…}';
      const out = {};
      for (const k of Object.keys(v).slice(0, 120)) {
        if (!/^[A-Za-z_$][\w$]{0,60}$/.test(k)) { out[':key'] = shape(v[k], depth + 1); continue; } // keys that are data (e.g. ids)
        out[k] = shape(v[k], depth + 1);
      }
      return out;
    }
    if (v === null) return 'null';
    if (typeof v === 'string') return /^\d{4}-\d{2}-\d{2}/.test(v) ? 'date-string' : /^-?\d+(\.\d+)?$/.test(v) ? 'number-string' : 'string';
    return typeof v;
  }

  function bodyShape(body) {
    if (body == null) return null;
    try {
      if (typeof body === 'string') return body.trim().startsWith('{') || body.trim().startsWith('[') ? shape(JSON.parse(body)) : 'text';
      if (typeof FormData !== 'undefined' && body instanceof FormData) return Object.fromEntries([...body.keys()].map((k) => [k, 'form-field']));
      if (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) return Object.fromEntries([...body.keys()].map((k) => [k, 'form-field']));
      if (typeof Blob !== 'undefined' && body instanceof Blob) return 'file';
      return shape(body);
    } catch { return 'unreadable'; }
  }

  function report(method, url, reqBody, status, resText) {
    const m = API.exec(String(url || ''));
    if (!m) return;
    let res = null;
    try { res = resText ? shape(JSON.parse(resText)) : null; } catch { res = 'not-json'; }
    window.postMessage({ __mecEvcShape: { method: String(method || 'GET').toUpperCase(), path: cleanPath(m[1], m[2]), req: bodyShape(reqBody), res, status } }, location.origin);
  }

  // XMLHttpRequest (what eVisionCare's Angular screens use).
  const open = XMLHttpRequest.prototype.open;
  const send = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__mec = { method, url: String(url) };
    return open.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.send = function (body) {
    const info = this.__mec;
    if (info && API.test(info.url)) {
      this.addEventListener('loadend', () => {
        let text = null;
        try { text = this.responseType === '' || this.responseType === 'text' ? this.responseText : (this.responseType === 'json' ? JSON.stringify(this.response) : null); } catch { /* */ }
        report(info.method, info.url, body, this.status, text);
      });
    }
    return send.call(this, body);
  };

  // fetch (in case some screens use it).
  const origFetch = window.fetch;
  if (origFetch) {
    window.fetch = function (input, init = {}) {
      const url = typeof input === 'string' ? input : (input && input.url) || '';
      const p = origFetch.apply(this, arguments);
      if (API.test(url)) {
        p.then((r) => r.clone().text().then((t) => report(init.method || (input && input.method) || 'GET', url, init.body, r.status, t))).catch(() => {});
      }
      return p;
    };
  }
})();
