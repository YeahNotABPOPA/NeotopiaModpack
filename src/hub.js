/**
 * NeoPack — the menu (MAIN world).
 *
 * A left sidebar with five pages, one open at a time:
 *
 *   Dashboard  who you are, where you are, gems, and every module at a glance
 *   Visuals    ESP boxes + an independent tracer per category, block filters,
 *              hitboxes, names/ids, mouse coordinates, fullbright, world data
 *   Farm       auto fishing, automatic platform farming and depot discovery, and
 *              the world cleaner
 *   Misc       parkour, world finder, Neo Bird, zoom and background activity
 *   Settings   master switch, diagnostics and the reset
 *
 * All state lives in Neo.config — the panel never keeps its own copy, so the
 * popup, the panel and the modules can never disagree. Every control carries a
 * `data-tip` description that shows on hover.
 */
(function (root) {
  'use strict';

  var Neo = root.Neo;
  if (!Neo || Neo.hub) return;

  var SECTIONS = [
    { id: 'dashboard', name: 'Dashboard', icon: 'grid' },
    { id: 'visuals', name: 'Visuals', icon: 'eye' },
    { id: 'farm', name: 'Farm', icon: 'fish' },
    { id: 'misc', name: 'Misc', icon: 'spark' },
    { id: 'settings', name: 'Settings', icon: 'gear' }
  ];

  // old ids still work so nothing that called Neo.hub.section() breaks
  var ALIAS = {
    overview: 'dashboard',
    visual: 'visuals',
    scanner: 'visuals',
    movement: 'misc',
    parkour: 'misc',
    finder: 'misc'
  };

  var ICONS = {
    grid: '<path d="M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z"/>',
    fish: '<path d="M3 12c3-4 7-6 11-6 3 0 5 2 6 6-1 4-3 6-6 6-4 0-8-2-11-6z"/><circle cx="15.5" cy="10.5" r="1.2" fill="currentColor" stroke="none"/>',
    bird: '<path d="M4 15c3 0 5-2 5-5 0-3 2-5 5-5 2 0 4 1 5 3-2 0-3 1-3 2 2 1 3 3 3 5-2-1-4-1-6 0-3 1-6 0-9 0z"/>',
    eye: '<path d="M2 12s4-6 10-6 10 6 10 6-4 6-10 6S2 12 2 12z"/><circle cx="12" cy="12" r="2.6"/>',
    radar: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3.4"/><path d="M12 12l6-6"/>',
    world: '<circle cx="12" cy="12" r="8"/><path d="M4 12h16M12 4c3 3 3 13 0 16-3-3-3-13 0-16z"/>',
    gear: '<circle cx="12" cy="12" r="3.2"/><path d="M12 3v2.4M12 18.6V21M3 12h2.4M18.6 12H21M5.6 5.6l1.7 1.7M16.7 16.7l1.7 1.7M18.4 5.6l-1.7 1.7M7.3 16.7l-1.7 1.7"/>',
    bolt: '<path d="M13 2L4 14h6l-1 8 9-12h-6z"/>',
    boot: '<path d="M6 4v7l-2 3v5h11c3 0 4-2 4-4 0-2-2-3-4-3l-3-1V4z"/><path d="M9 14h4"/>',
    spark: '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/><path d="M18 16l.9 2.1L21 19l-2.1.9L18 22l-.9-2.1L15 19l2.1-.9z"/>',
    key: '<circle cx="8" cy="12" r="3.4"/><path d="M11.4 12H21M17 12v3M20 12v2.4"/>',
    chest: '<path d="M3 10h18v9H3z"/><path d="M3 10l2-4h14l2 4M10 10h4v4h-4z"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2.4M12 19.6V22M2 12h2.4M19.6 12H22M5 5l1.7 1.7M17.3 17.3L19 19M19 5l-1.7 1.7M6.7 17.3L5 19"/>',
    close: '<path d="M6 6l12 12M18 6L6 18"/>',
    chevron: '<path d="M6 9l6 6 6-6"/>',
    target: '<circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2"/>',
    trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
    play: '<path d="M7 4l13 8-13 8z"/>',
    stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
    zoom: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5M8.5 11h5M11 8.5v5"/>',
    map: '<path d="M3 6l6-3 6 3 6-3v15l-6 3-6-3-6 3z"/><path d="M9 3v15M15 6v15"/>',
    seed: '<path d="M12 21c-4-3-7-6-7-10a7 7 0 0 1 14 0c0 4-3 7-7 10z"/><path d="M12 8v6"/>'
  };

  function svg(name, size) {
    var body = ICONS[name] || ICONS.grid;
    return '<svg viewBox="0 0 24 24" width="' + (size || 16) + '" height="' + (size || 16) +
      '" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" ' +
      'stroke-linejoin="round">' + body + '</svg>';
  }

  // ---------------------------------------------------------------- dom kit

  function h(tag, cls, text) {
    var el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined && text !== null) el.textContent = String(text);
    return el;
  }

  function get(path) {
    return Neo.get(path);
  }

  function patchOf(path, value) {
    var parts = String(path).split('.');
    var out = {};
    var cur = out;
    for (var i = 0; i < parts.length - 1; i += 1) {
      cur[parts[i]] = {};
      cur = cur[parts[i]];
    }
    cur[parts[parts.length - 1]] = value;
    return out;
  }

  function set(path, value) {
    Neo.save(patchOf(path, value));
  }

  /** Attach a hover description (the floating bubble, see showTip). */
  function tip(el, text) {
    if (!el || !text) return el;
    el.setAttribute('data-tip', text);
    return el;
  }

  function iconBox(name, cls) {
    var el = h('span', 'nt-ico' + (cls ? ' ' + cls : ''));
    el.innerHTML = svg(name, 15);
    return el;
  }

  function card(title, iconName, accent, description, wide) {
    var el = h('div', 'nt-card' + (accent ? ' acc-' + accent : '') + (wide ? ' wide' : ''));
    var head = h('div', 'nt-card-h');
    head.appendChild(iconBox(iconName || 'bolt'));
    head.appendChild(h('div', 'nt-card-t', title));
    el.appendChild(head);
    if (description) el.appendChild(h('div', 'nt-card-d', description));
    var body = h('div', 'nt-card-b');
    el.appendChild(body);
    el.body = body;
    tip(el, description || title);
    return el;
  }

  function toggleRow(label, path, hint, description) {
    var row = h('label', 'nt-row nt-toggle');
    var text = h('div', 'nt-row-t');
    text.appendChild(h('div', 'nt-lbl', label));
    if (hint) text.appendChild(h('div', 'nt-hint', hint));
    row.appendChild(text);
    var sw = h('span', 'nt-switch');
    var input = document.createElement('input');
    input.type = 'checkbox';
    input.setAttribute('aria-label', label);
    input.checked = !!get(path);
    input.addEventListener('change', function () {
      set(path, input.checked);
    });
    sw.appendChild(input);
    sw.appendChild(h('i'));
    row.appendChild(sw);
    row.input = input;
    row.sync = function () {
      input.checked = !!get(path);
    };
    tip(row, description || hint || label);
    return row;
  }

  /** A compact labelled checkbox: "box", "line", with a tiny caption. */
  function mini(label, path, description) {
    var wrap = h('label', 'nt-mini');
    wrap.appendChild(h('span', '', label));
    var cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = !!get(path);
    cb.addEventListener('change', function () {
      set(path, cb.checked);
      refresh();
    });
    wrap.appendChild(cb);
    tip(wrap, description || label);
    wrap.sync = function () {
      cb.checked = !!get(path);
    };
    return wrap;
  }

  /**
   * One ESP category: a master switch plus an independent box/line switch, so
   * "ESP only, no tracers" and "tracers only" are both one click.
   */
  function espRow(label, masterPath, espPath, tracerPath, hint, description) {
    var row = h('div', 'nt-row');
    var text = h('div', 'nt-row-t');
    text.appendChild(h('div', 'nt-lbl', label));
    if (hint) text.appendChild(h('div', 'nt-hint', hint));
    row.appendChild(text);

    var minis = h('span', 'nt-minis');
    if (espPath) minis.appendChild(mini('box', espPath, label + ': draw a box around every one.'));
    if (tracerPath) minis.appendChild(mini('line', tracerPath, label + ': draw a tracer from you to it.'));
    row.appendChild(minis);

    var sw = h('span', 'nt-switch');
    var input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = !!get(masterPath);
    input.addEventListener('change', function () {
      set(masterPath, input.checked);
      if (input.checked) {
        if (espPath && !get(espPath) && tracerPath && !get(tracerPath)) set(espPath, true);
      }
    });
    sw.appendChild(input);
    sw.appendChild(h('i'));
    row.appendChild(sw);

    row.sync = function () {
      input.checked = !!get(masterPath);
      Array.prototype.forEach.call(minis.childNodes, function (node) {
        if (node && node.sync) node.sync();
      });
    };
    tip(row, description || hint || label);
    return row;
  }

  function slider(label, path, min, max, step, suffix, description, onDone) {
    var row = h('div', 'nt-row nt-slider-row');
    var top = h('div', 'nt-row-t');
    var lbl = h('div', 'nt-lbl', label);
    var val = h('div', 'nt-val', String(get(path)) + (suffix || ''));
    top.appendChild(lbl);
    top.appendChild(val);
    row.appendChild(top);
    var input = document.createElement('input');
    input.type = 'range';
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.value = String(get(path));
    input.setAttribute('aria-label', label);
    input.className = 'nt-range';
    input.addEventListener('input', function () {
      val.textContent = input.value + (suffix || '');
    });
    input.addEventListener('change', function () {
      set(path, Number(input.value));
      if (onDone) onDone();
    });
    row.appendChild(input);
    row.input = input;
    row.sync = function () {
      if (document.activeElement === input || input.matches(':active')) return;
      input.value = String(get(path));
      val.textContent = input.value + (suffix || '');
    };
    tip(row, description || label);
    return row;
  }

  function button(label, cls, onClick, description) {
    var b = h('button', 'nt-btn' + (cls ? ' ' + cls : ''), label);
    b.addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      onClick(ev);
    });
    tip(b, description || label);
    return b;
  }

  function statBox(label) {
    var box = h('div', 'nt-stat');
    var v = h('b', '', '–');
    box.appendChild(v);
    box.appendChild(h('span', '', label));
    box.set = function (text) {
      v.textContent = text === undefined || text === null ? '–' : String(text);
    };
    return box;
  }

  function statsRow() {
    var row = h('div', 'nt-stats');
    row.boxes = [];
    for (var i = 0; i < arguments.length; i += 1) {
      var b = statBox(arguments[i]);
      row.appendChild(b);
      row.boxes.push(b);
    }
    return row;
  }

  function kv(label) {
    var row = h('div', 'nt-kv');
    row.appendChild(h('span', '', label));
    var v = h('b', '', '–');
    row.appendChild(v);
    row.set = function (text) {
      v.textContent = text === undefined || text === null ? '–' : String(text);
    };
    return row;
  }

  function note(text) {
    var el = h('div', 'nt-note', text || '');
    el.set = function (t, bad) {
      el.textContent = t || '';
      el.classList.toggle('bad', !!bad);
    };
    return el;
  }

  function bar() {
    var wrap = h('div', 'nt-bar');
    var fill = h('i');
    wrap.appendChild(fill);
    wrap.set = function (pct, color) {
      fill.style.width = Math.max(0, Math.min(100, pct)).toFixed(1) + '%';
      if (color) fill.style.background = color;
    };
    wrap.set(0);
    return wrap;
  }

  function listBox(emptyText) {
    var el = h('div', 'nt-list');
    el.empty = emptyText || 'nothing yet';
    el.fill = function (rows) {
      el.textContent = '';
      if (!rows.length) {
        el.appendChild(h('div', 'nt-empty', el.empty));
        return;
      }
      for (var i = 0; i < rows.length; i += 1) el.appendChild(rows[i]);
    };
    el.fill([]);
    return el;
  }

  function listRow(children, cls) {
    var row = h('div', 'nt-lrow' + (cls ? ' ' + cls : ''));
    for (var i = 0; i < children.length; i += 1) {
      if (children[i]) row.appendChild(children[i]);
    }
    return row;
  }

  function textBox(label, path, placeholder, description) {
    var row = h('div', 'nt-row');
    row.appendChild(h('div', 'nt-lbl', label));
    var input = document.createElement('input');
    input.type = 'text';
    input.className = 'nt-input';
    input.value = get(path) || '';
    input.setAttribute('aria-label', label);
    input.placeholder = placeholder || '';
    input.addEventListener('change', function () {
      set(path, input.value.trim() || null);
    });
    row.appendChild(input);
    row.sync = function () {
      if (document.activeElement !== input) input.value = get(path) || '';
    };
    tip(row, description || label);
    return row;
  }

  function segment(values, current, onPick, description) {
    var seg = h('div', 'nt-seg');
    values.forEach(function (value) {
      var b = h('button', '', value.label);
      b.dataset.value = String(value.value);
      b.classList.toggle('on', Number(value.value) === Number(current));
      b.addEventListener('click', function () {
        onPick(value.value);
      });
      seg.appendChild(b);
    });
    tip(seg, description || 'pick one');
    return seg;
  }

  // ---------------------------------------------------------------- shell

  var ui = null;
  var active = 'dashboard';
  var refreshers = [];
  var pageScroll = {};

  var CSS = [
    '#neo-toolkit{position:fixed;right:14px;bottom:14px;z-index:2147483000;width:720px;max-width:calc(100vw - 24px);',
    'font:12px/1.45 Inter,ui-sans-serif,system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#e6e7ea;',
    'pointer-events:none;--bg:#0b0d10;--surface:#12141a;--surface-2:#181b22;--line:rgba(255,255,255,.06);',
    '--line-2:rgba(255,255,255,.10);--text:#e6e7ea;--text-2:#9aa0a6;--text-3:#6b7280;--acc:#f97316;',
    '--acc-soft:rgba(249,115,22,.14);--good:#22c55e;--bad:#ef4444;--warn:#f59e0b;--gold:#f59e0b}',
    '#neo-toolkit *{box-sizing:border-box}',
    '#neo-toolkit .nt-shell{pointer-events:auto;display:flex;background:var(--surface);',
    'border:1px solid var(--line);border-radius:8px;box-shadow:0 8px 24px rgba(0,0,0,.4);',
    'overflow:hidden;animation:nt-in .2s cubic-bezier(.2,.8,.2,1)}',
    '@keyframes nt-in{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}',
    '#neo-toolkit .nt-shell *{transition:background-color .15s ease,color .15s ease,border-color .15s ease,opacity .15s ease,transform .15s ease}',
    '#neo-toolkit .nt-side{width:144px;flex:none;display:flex;flex-direction:column;gap:2px;padding:10px 8px;',
    'background:var(--bg);border-right:1px solid var(--line)}',
    '#neo-toolkit .nt-brand{display:flex;align-items:center;gap:8px;padding:2px 3px 9px;margin-bottom:5px;border-bottom:1px solid var(--line)}',
    '#neo-toolkit .nt-brand b{display:block;font-size:11.5px;letter-spacing:.02em}',
    '#neo-toolkit .nt-brand small{display:block;color:var(--text-3);font-size:8.5px;letter-spacing:.11em;text-transform:uppercase}',
    '#neo-toolkit .nt-nav{display:flex;flex-direction:column;gap:2px}',
    '#neo-toolkit .nt-nav button{position:relative;display:flex;align-items:center;gap:8px;width:100%;padding:6px 8px;',
    'border:0;border-radius:6px;background:transparent;color:var(--text-2);cursor:pointer;text-align:left}',
    '#neo-toolkit .nt-nav button:hover{background:rgba(255,255,255,.04);color:var(--text)}',
    '#neo-toolkit .nt-nav button.on{background:var(--acc-soft);color:var(--text)}',
    '#neo-toolkit .nt-nav button .nt-ico{width:18px;height:18px;border-radius:5px;color:var(--text-2)}',
    '#neo-toolkit .nt-nav button.on .nt-ico{color:var(--acc)}',
    '#neo-toolkit .nt-nav button .nt-lbl{flex:1;font-size:11.5px;font-weight:500}',
    '#neo-toolkit .nt-nav button .dot{width:6px;height:6px;border-radius:50%;background:var(--good);opacity:0;transition:opacity .2s}',
    '#neo-toolkit .nt-nav button.live .dot{opacity:1}',
    '#neo-toolkit .nt-side-foot{margin-top:auto;display:flex;flex-direction:column;gap:6px;padding-top:8px;border-top:1px solid var(--line)}',
    '#neo-toolkit .nt-master{width:100%;display:flex;align-items:center;justify-content:center;gap:6px;padding:6px 8px;',
    'border-radius:6px;border:1px solid var(--line-2);background:rgba(34,197,94,.1);color:#86efac;',
    'font:600 10.5px Inter,ui-sans-serif;letter-spacing:.08em;cursor:pointer}',
    '#neo-toolkit .nt-master.off{border-color:rgba(239,68,68,.3);background:rgba(239,68,68,.1);color:#fca5a5}',
    '#neo-toolkit .nt-version{color:var(--text-3);font-size:9px;text-align:center;letter-spacing:.06em}',
    '#neo-toolkit .nt-main{flex:1;min-width:0;display:flex;flex-direction:column;height:min(88vh,760px)}',
    '#neo-toolkit .nt-head{display:flex;align-items:center;gap:8px;padding:10px 12px;border-bottom:1px solid var(--line);flex:none}',
    '#neo-toolkit .nt-logo{width:20px;height:20px;border-radius:6px;display:grid;place-items:center;color:#fff;background:var(--acc);flex:none}',
    '#neo-toolkit .nt-title{font-weight:600;letter-spacing:.01em;flex:1;font-size:12.5px}',
    '#neo-toolkit .nt-title small{display:block;font-weight:400;color:var(--text-3);font-size:10px;letter-spacing:0}',
    '#neo-toolkit .nt-iconbtn{width:24px;height:24px;border:0;border-radius:6px;background:transparent;color:var(--text-2);',
    'display:grid;place-items:center;cursor:pointer;flex:none}',
    '#neo-toolkit .nt-iconbtn:hover{background:rgba(255,255,255,.06);color:var(--text)}',
    '#neo-toolkit .nt-body{flex:1;min-height:0;padding:10px 12px 12px;overflow:auto;scrollbar-width:thin}',
    '#neo-toolkit .nt-body::-webkit-scrollbar{width:6px}',
    '#neo-toolkit .nt-body::-webkit-scrollbar-thumb{background:rgba(255,255,255,.1);border-radius:3px}',
    '#neo-toolkit .nt-page{display:none}',
    '#neo-toolkit .nt-page.on{display:block;animation:nt-page .16s ease-out}',
    '@keyframes nt-page{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:none}}',
    '#neo-toolkit .nt-cards{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;align-items:start}',
    '#neo-toolkit .nt-card{background:var(--surface-2);border:1px solid var(--line);border-radius:8px;padding:9px 10px;min-width:0}',
    '#neo-toolkit .nt-card.wide{grid-column:1/-1}',
    '#neo-toolkit .nt-card-h{display:flex;align-items:center;gap:7px;margin-bottom:6px}',
    '#neo-toolkit .nt-card-t{font-weight:600;font-size:11.5px;letter-spacing:.01em;flex:1}',
    '#neo-toolkit .nt-card-d{color:var(--text-3);font-size:10px;line-height:1.35;margin:-2px 0 6px}',
    '#neo-toolkit .nt-ico{display:grid;place-items:center;width:20px;height:20px;border-radius:5px;color:var(--acc);',
    'background:rgba(249,115,22,.12);flex:none}',
    '#neo-toolkit .nt-hero{display:flex;align-items:center;gap:10px;padding:10px;border-radius:8px;margin-bottom:8px;',
    'grid-column:1/-1;background:var(--surface-2);border:1px solid var(--line)}',
    '#neo-toolkit .nt-hero .t{flex:1;min-width:0}',
    '#neo-toolkit .nt-hero .t b{display:block;font-size:12.5px}',
    '#neo-toolkit .nt-hero .t span{color:var(--text-3);font-size:10.5px}',
    '#neo-toolkit .nt-row{display:flex;align-items:center;gap:8px;padding:3px 0;min-width:0}',
    '#neo-toolkit .nt-toggle{cursor:pointer}',
    '#neo-toolkit .nt-row-t{flex:1;min-width:0}',
    '#neo-toolkit .nt-lbl{font-size:11.5px}',
    '#neo-toolkit .nt-hint{color:var(--text-3);font-size:10px;margin-top:1px}',
    '#neo-toolkit .nt-val{color:var(--acc);font-size:10.5px;font-variant-numeric:tabular-nums}',
    '#neo-toolkit .nt-minis{display:flex;gap:7px;flex:none}',
    '#neo-toolkit .nt-mini{display:flex;flex-direction:column;align-items:center;gap:1px;color:var(--text-3);',
    'font-size:8px;text-transform:uppercase;letter-spacing:.07em;cursor:pointer;user-select:none}',
    '#neo-toolkit .nt-mini input{width:13px;height:13px;margin:0;accent-color:var(--acc);cursor:pointer}',
    '#neo-toolkit .nt-switch{position:relative;width:32px;height:17px;flex:none}',
    '#neo-toolkit .nt-switch input{position:absolute;opacity:0;width:100%;height:100%;margin:0;cursor:pointer;z-index:2}',
    '#neo-toolkit .nt-switch input:disabled{cursor:default}',
    '#neo-toolkit .nt-switch i{position:absolute;inset:0;border-radius:999px;background:rgba(255,255,255,.12);transition:background-color .16s ease}',
    '#neo-toolkit .nt-switch i::after{content:"";position:absolute;left:2px;top:2px;width:13px;height:13px;border-radius:50%;',
    'background:#d1d5db;transition:transform .16s ease,background-color .16s ease}',
    '#neo-toolkit .nt-switch input:checked + i{background:var(--acc)}',
    '#neo-toolkit .nt-switch input:checked + i::after{transform:translateX(15px);background:#fff}',
    '#neo-toolkit .nt-slider-row{flex-direction:column;align-items:stretch;gap:2px;padding:5px 0}',
    '#neo-toolkit .nt-slider-row .nt-row-t{display:flex;justify-content:space-between;gap:8px}',
    '#neo-toolkit .nt-range{-webkit-appearance:none;appearance:none;width:100%;height:3px;border-radius:2px;margin:4px 0 2px;',
    'background:rgba(255,255,255,.12);outline:0}',
    '#neo-toolkit .nt-range::-webkit-slider-thumb{-webkit-appearance:none;width:12px;height:12px;border-radius:50%;',
    'background:var(--acc);cursor:pointer;border:2px solid var(--surface)}',
    '#neo-toolkit .nt-stats{display:flex;gap:6px;margin:6px 0 2px}',
    '#neo-toolkit .nt-stat{flex:1;background:var(--bg);border:1px solid var(--line);border-radius:6px;padding:4px 6px;text-align:center}',
    '#neo-toolkit .nt-stat b{display:block;font-size:13px;font-variant-numeric:tabular-nums}',
    '#neo-toolkit .nt-stat span{color:var(--text-3);font-size:9px;text-transform:uppercase;letter-spacing:.07em}',
    '#neo-toolkit .nt-kv{display:flex;justify-content:space-between;gap:8px;padding:2px 0;font-size:11px;color:var(--text-2)}',
    '#neo-toolkit .nt-kv b{color:var(--text);font-weight:500;font-variant-numeric:tabular-nums;text-align:right;',
    'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:62%}',
    '#neo-toolkit .nt-bar{height:6px;border-radius:3px;background:rgba(255,255,255,.08);overflow:hidden;margin:4px 0 3px}',
    '#neo-toolkit .nt-bar i{display:block;height:100%;width:0;border-radius:3px;background:var(--acc);transition:width .25s ease}',
    '#neo-toolkit .nt-note{color:var(--text-3);font-size:10.5px;margin-top:6px;min-height:13px}',
    '#neo-toolkit .nt-note.bad{color:var(--bad)}',
    '#neo-toolkit .nt-list{display:flex;flex-direction:column;gap:1px;margin-top:4px;max-height:150px;overflow:auto}',
    '#neo-toolkit .nt-lrow{display:flex;align-items:center;gap:6px;padding:2px 0;border-bottom:1px solid var(--line);font-size:11px}',
    '#neo-toolkit .nt-lrow:last-child{border-bottom:0}',
    '#neo-toolkit .nt-lrow .grow{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;cursor:pointer}',
    '#neo-toolkit .nt-lrow .grow:hover{color:var(--acc)}',
    '#neo-toolkit .nt-lrow .cnt{color:var(--gold);font-weight:600;font-variant-numeric:tabular-nums}',
    '#neo-toolkit .nt-lrow .dim{color:var(--text-3);font-variant-numeric:tabular-nums;font-size:10.5px}',
    '#neo-toolkit .nt-lrow.free .grow{color:var(--good)}',
    '#neo-toolkit .nt-lrow.locked .grow{color:#fca5a5}',
    '#neo-toolkit .nt-lrow img{width:14px;height:14px;image-rendering:pixelated;flex:none}',
    '#neo-toolkit .nt-empty{color:var(--text-3);font-size:10.5px;padding:2px 0}',
    '#neo-toolkit .nt-btns{display:flex;gap:6px;margin-top:8px;flex-wrap:wrap}',
    '#neo-toolkit .nt-btn{flex:1;min-width:64px;border:1px solid var(--line-2);border-radius:6px;background:rgba(255,255,255,.04);color:var(--text);',
    'padding:6px 8px;font:500 11px Inter,ui-sans-serif;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:5px}',
    '#neo-toolkit .nt-btn:hover{background:rgba(255,255,255,.08)}',
    '#neo-toolkit .nt-btn.primary{background:var(--acc);border-color:transparent;color:#fff}',
    '#neo-toolkit .nt-btn.primary:hover{background:#ea580c}',
    '#neo-toolkit .nt-btn.danger{background:rgba(239,68,68,.12);border-color:rgba(239,68,68,.3);color:#fca5a5}',
    '#neo-toolkit .nt-btn:disabled{opacity:.4;cursor:default}',
    '#neo-toolkit .nt-btn:active{transform:scale(.97)}',
    '#neo-toolkit .nt-seg{display:flex;gap:4px;margin-top:2px}',
    '#neo-toolkit .nt-seg button{flex:1;border:1px solid var(--line-2);background:rgba(255,255,255,.04);color:var(--text-2);',
    'border-radius:6px;padding:5px 0;font:500 11px Inter,ui-sans-serif;cursor:pointer}',
    '#neo-toolkit .nt-seg button.on{background:var(--acc);color:#fff;border-color:transparent}',
    '#neo-toolkit .nt-chips{display:flex;flex-wrap:wrap;gap:4px;margin-top:5px}',
    '#neo-toolkit .nt-chip{display:flex;align-items:center;gap:4px;padding:2px 6px;border-radius:6px;font-size:10.5px;cursor:pointer;',
    'background:rgba(255,255,255,.05);border:1px solid transparent;user-select:none}',
    '#neo-toolkit .nt-chip.off{opacity:.35}',
    '#neo-toolkit .nt-chip.rare{border-color:rgba(244,114,182,.5)}',
    '#neo-toolkit .nt-chip img{width:13px;height:13px;image-rendering:pixelated}',
    '#neo-toolkit .nt-chip .sw{width:8px;height:8px;border-radius:2px}',
    '#neo-toolkit .nt-progress{height:5px;border-radius:3px;background:rgba(255,255,255,.08);overflow:hidden;margin:6px 0 3px}',
    '#neo-toolkit .nt-progress i{display:block;height:100%;width:0;border-radius:3px;background:var(--acc);transition:width .25s ease}',
    '#neo-toolkit .nt-input{flex:1;background:var(--bg);border:1px solid var(--line-2);border-radius:6px;color:var(--text);',
    'font:11px Inter,ui-sans-serif;padding:4px 7px;outline:0;min-width:0}',
    '#neo-toolkit .nt-input:focus{border-color:var(--acc)}',
    '#neo-toolkit select.nt-input{appearance:auto;cursor:pointer}',
    '#neo-toolkit .nt-pill{pointer-events:auto;display:none;align-items:center;gap:6px;background:var(--surface);',
    'border:1px solid var(--line);border-radius:999px;padding:6px 12px 6px 8px;cursor:pointer;color:var(--text);',
    'box-shadow:0 4px 12px rgba(0,0,0,.4);font:500 11px Inter,ui-sans-serif}',
    '#neo-toolkit .nt-pill .nt-logo{width:18px;height:18px;border-radius:6px}',
    '#neo-toolkit .nt-search{width:118px;background:var(--bg);border:1px solid var(--line-2);border-radius:6px;',
    'color:var(--text);font:11px Inter,ui-sans-serif;padding:3px 7px;outline:0;flex:none}',
    '#neo-toolkit .nt-search:focus{border-color:var(--acc)}',
    '#neo-toolkit.closed .nt-shell{display:none}',
    '#neo-toolkit.closed{width:auto}',
    '#neo-toolkit.closed .nt-pill{display:flex}',
    '#neo-toolkit .nt-legend{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px}',
    '#neo-toolkit .nt-legend span{display:flex;align-items:center;gap:4px;font-size:10px;color:var(--text-3)}',
    '#neo-toolkit .nt-legend i{width:9px;height:9px;border-radius:2px;display:block}',
    '#neo-toolkit .nt-tip{position:fixed;left:0;top:0;max-width:250px;padding:6px 8px;border-radius:6px;',
    'background:var(--bg);border:1px solid var(--line-2);color:var(--text);font-size:10.5px;line-height:1.4;',
    'box-shadow:0 4px 12px rgba(0,0,0,.4);pointer-events:none;opacity:0;transform:translateY(2px);transition:opacity .12s,transform .12s;z-index:6}',
    '#neo-toolkit .nt-tip.on{opacity:1;transform:none}',
    '#neo-toolkit button[data-tip],#neo-toolkit label[data-tip]{cursor:pointer}',
    '#neo-toolkit :is(button,input,select,textarea):focus-visible{outline:2px solid var(--acc);outline-offset:2px}',
    '#neo-toolkit .nt-switch input:focus-visible + i{outline:2px solid var(--acc);outline-offset:2px}',
    '#neo-toolkit .nt-search-empty{padding:24px;text-align:center;color:var(--text-3)}',
    '#neo-toolkit .nt-iconbtn{min-width:28px;min-height:28px}',
    '#neo-toolkit .nt-search{width:135px;min-height:28px}',
    '#neo-toolkit .nt-nav button{min-height:32px}',
    '@media(max-width:640px){',
    '#neo-toolkit{right:8px;bottom:8px;max-width:calc(100vw - 16px)}',
    '#neo-toolkit .nt-side{width:100px;padding:8px 5px}',
    '#neo-toolkit .nt-brand{gap:4px}#neo-toolkit .nt-brand b{font-size:9px}',
    '#neo-toolkit .nt-nav button{gap:5px;padding:7px 4px}',
    '#neo-toolkit .nt-cards{grid-template-columns:minmax(0,1fr)}',
    '#neo-toolkit .nt-head{flex-wrap:wrap;padding:8px}',
    '#neo-toolkit .nt-search{order:5;width:100%}',
    '#neo-toolkit .nt-body{padding:8px}#neo-toolkit .nt-main{height:min(84vh,760px)}',
    '}',
    '@media(prefers-reduced-motion:reduce){#neo-toolkit *{transition:none!important;animation:none!important}}'
  ].join('');

  // ---------------------------------------------------------------- tooltips

  var tipEl = null;

  function showTip(target, x, y) {
    var text = target && target.getAttribute && target.getAttribute('data-tip');
    if (!text || !tipEl) {
      if (tipEl) tipEl.classList.remove('on');
      return;
    }
    tipEl.textContent = text;
    tipEl.classList.add('on');
    var box = tipEl.getBoundingClientRect();
    var left = Math.min(root.innerWidth - box.width - 10, Math.max(10, x + 14));
    var top = Math.min(root.innerHeight - box.height - 10, Math.max(10, y + 16));
    tipEl.style.left = left + 'px';
    tipEl.style.top = top + 'px';
  }

  function hideTip() {
    if (tipEl) tipEl.classList.remove('on');
  }

  // ---------------------------------------------------------------- dashboard

  function runnerCount() {
    var st = Neo.status.modules || {};
    var n = 0;
    if (st.fishing && st.fishing.phase && st.fishing.phase !== 'off' && Neo.config.fishing.on) n += 1;
    if (st.farm && st.farm.on) n += 1;
    if (st.cleaner && st.cleaner.on) n += 1;
    if (st.finder && st.finder.running) n += 1;
    if (st.bird && st.bird.running) n += 1;
    if (st.parkour && st.parkour.on) n += 1;
    return n;
  }

  /** One module line: icon, live status, on/off switch, click name to jump. */
  function moduleRow(name, iconName, onPath, statusFn, page, description) {
    var row = h('div', 'nt-row');
    row.appendChild(iconBox(iconName));
    var text = h('div', 'nt-row-t');
    var lbl = h('div', 'nt-lbl', name);
    if (page) {
      lbl.style.cursor = 'pointer';
      lbl.addEventListener('click', function () {
        selectSection(page);
      });
    }
    var hint = h('div', 'nt-hint');
    text.appendChild(lbl);
    text.appendChild(hint);
    row.appendChild(text);

    var input = null;
    if (onPath) {
      var sw = h('span', 'nt-switch');
      input = document.createElement('input');
      input.type = 'checkbox';
      input.addEventListener('change', function () {
        var patch = patchOf(onPath, input.checked);
        if (input.checked) patch.master = true;
        Neo.save(patch);
        refresh();
      });
      sw.appendChild(input);
      sw.appendChild(h('i'));
      row.appendChild(sw);
    }

    row.sync = function () {
      if (input) input.checked = !!(Neo.config.master && get(onPath));
      hint.textContent = statusFn ? statusFn() : '';
    };
    tip(row, description);
    return row;
  }

  function sectionDashboard(body) {
    var hero = h('div', 'nt-hero');
    var logo = h('div', 'nt-logo');
    logo.innerHTML = svg('bolt', 13);
    hero.appendChild(logo);
    var t = h('div', 't');
    var title = h('b');
    var sub = h('span');
    t.appendChild(title);
    t.appendChild(sub);
    hero.appendChild(t);
    var sw = h('span', 'nt-switch');
    var masterInput = document.createElement('input');
    masterInput.type = 'checkbox';
    masterInput.checked = !!Neo.config.master;
    masterInput.addEventListener('change', function () {
      Neo.save({ master: masterInput.checked });
      refresh();
    });
    sw.appendChild(masterInput);
    sw.appendChild(h('i'));
    hero.appendChild(sw);
    tip(hero, 'Master switch: turns every module off at once without losing any setting.');
    hero.sync = function () {
      var live = runnerCount();
      title.textContent = Neo.config.master ? (live ? live + ' module(s) running' : 'NeoPack ready') : 'NeoPack paused';
      sub.textContent = Neo.config.master
        ? 'Alt+B hides this menu · every module runs in the page'
        : 'every module is switched off';
      masterInput.checked = !!Neo.config.master;
    };
    body.appendChild(hero);

    // --------------------------------------------------------- character
    var who = card('Character', 'world', 'violet', 'Live from the game state and the socket.', true);
    var nameRow = kv('Name');
    var worldRow = kv('World');
    var posRow = kv('Position');
    var gemsRow = kv('Gems');
    var slotRow = kv('Bag');
    var hpLabel = h('div', 'nt-kv');
    hpLabel.appendChild(h('span', '', 'Health'));
    var hpVal = h('b', '', '–');
    hpLabel.appendChild(hpVal);
    var hpBar = bar();
    who.body.appendChild(nameRow);
    who.body.appendChild(hpLabel);
    who.body.appendChild(hpBar);
    who.body.appendChild(worldRow);
    who.body.appendChild(posRow);
    who.body.appendChild(gemsRow);
    who.body.appendChild(slotRow);
    body.appendChild(who);

    // --------------------------------------------------------- modules
    var mods = card('Modules', 'grid', null, 'Everything NeoPack can run. Click a name to open its page.', true);
    var rows = [];
    rows.push(moduleRow('Auto fishing', 'fish', 'fishing.on', function () {
      var st = Neo.status.modules.fishing || {};
      if (!Neo.config.master || !Neo.config.fishing.on) return 'switched off';
      return (st.phase || 'idle') + ' · ' + ((st.stats && st.stats.gems) || st.gems || 0) + ' gems' +
        (st.error ? ' · ' + st.error : '');
    }, 'farm', 'Casts, plays the fight, walks to a bank and empties the bag when it fills.'));
    rows.push(moduleRow('Smart farm', 'seed', 'farm.on', function () {
      var st = Neo.status.modules.farm || {};
      if (!Neo.config.master || !Neo.config.farm.on) return 'switched off';
      return (st.phase || 'idle') + ' · ' + (st.planted || 0) + ' planted · ' + (st.grown || 0) + ' ready' +
        (st.error ? ' · ' + st.error : '');
    }, 'farm', 'Generic plant → wait → harvest loop driven by the farm plan and the world map.'));
    rows.push(moduleRow('World cleaner', 'trash', 'cleaner.on', function () {
      var st = Neo.status.modules.cleaner || {};
      if (!Neo.config.master || !Neo.config.cleaner.on) return 'switched off';
      return (st.phase || 'idle') + ' · ' + (st.stats ? st.stats.broken : 0) + ' broken · ' +
        (st.remaining || 0) + ' left' + (st.error ? ' · ' + st.error : '');
    }, 'farm', 'Sweeps the world top-to-bottom and breaks lava only when it is within reach, keeping the blocks you marked safe.'));
    rows.push(moduleRow('Visual engine', 'eye', 'visual.on', function () {
      var st = Neo.status.modules.visual || {};
      if (!Neo.config.master || !Neo.config.visual.on) return 'overlay hidden';
      return (st.traced || 0) + ' tracers · ' + ((st.counts && st.counts.locks) || 0) + ' locks · ' +
        (st.boxes || 0) + ' boxes';
    }, 'visuals', 'ESP boxes, per-category tracers, block highlights, fullbright and mouse coordinates.'));
    rows.push(moduleRow('World finder', 'world', 'finder.on', function () {
      var st = Neo.status.modules.finder || {};
      if (!Neo.config.master || (!Neo.config.finder.on && !st.running)) return 'idle';
      return (st.running ? 'scanning ' + (st.cand || '') : st.phase || 'idle') +
        ' · ' + ((st.counters && st.counters.free) || 0) + ' free';
    }, 'misc', 'Walks short world names, joins each one and classifies it as free or locked.'));
    rows.push(moduleRow('Neo Bird', 'bird', 'bird.on', function () {
      var st = Neo.status.modules.bird || {};
      if (!Neo.config.master || !Neo.config.bird.on) return 'switched off';
      if (st.running) return (st.phase || 'idle') + ' · best ' + ((st.stats && st.stats.best) || 0);
      return st.phase === 'nogame' ? 'open the Neo Bird app' : (st.phase || 'idle');
    }, 'misc', 'Physics-exact autopilot for the NeoPhone mini game.'));
    rows.push(moduleRow('Parkour', 'boot', null, function () {
      var st = Neo.status.modules.parkour || {};
      if (st.on) return (st.phase || 'walking') + ' · ' + (st.at || 0) + '/' + (st.steps || 0);
      return st.phase === 'done' ? 'arrived' : 'idle';
    }, 'misc', 'Walk to a picked tile across gaps and platforms.'));
    rows.forEach(function (row) {
      mods.body.appendChild(row);
    });
    body.appendChild(mods);

    // --------------------------------------------------------- session
    var session = card('Session', 'radar', null, 'What NeoPack sees right now.');
    var socket = kv('Socket');
    var camera = kv('Camera');
    var drops = kv('Drops');
    var focus = kv('Background');
    var scans = kv('Scanner');
    session.body.appendChild(socket);
    session.body.appendChild(camera);
    session.body.appendChild(drops);
    session.body.appendChild(focus);
    session.body.appendChild(scans);
    body.appendChild(session);

    var quick = card('Quick actions', 'bolt', null, 'The switches used most.');
    var qb = h('div', 'nt-btns');
    var pickBtn = button('Pick tiles', '', function () {
      Neo.save({ visual: { on: true, pickMode: !Neo.config.visual.pickMode } });
      refresh();
    }, 'Click tiles in the world to highlight them; alt+click learns the block type.');
    qb.appendChild(pickBtn);
    qb.appendChild(button('Clear picks', '', function () {
      if (Neo.visual) Neo.visual.clear();
    }, 'Forget every tile you highlighted.'));
    var mapBtn = button('Open farm map', '', function () {
      if (Neo.farm) Neo.farm.openDump();
    }, 'Open the colour-coded world map with the farm plan in a new tab.');
    qb.appendChild(mapBtn);
    var stopBtn = button('Stop everything', 'danger', function () {
      Neo.save({ master: false });
      refresh();
    }, 'Pause every module without losing a single setting.');
    qb.appendChild(stopBtn);
    quick.body.appendChild(qb);
    body.appendChild(quick);

    refreshers.push(function () {
      hero.sync();
      rows.forEach(function (row) {
        row.sync();
      });
      pickBtn.classList.toggle('primary', !!Neo.config.visual.pickMode);
      pickBtn.textContent = Neo.config.visual.pickMode ? 'Picker on' : 'Pick tiles';

      var p = Neo.player && Neo.player.snapshot ? Neo.player.snapshot() : null;
      var sc = Neo.status.modules.scanner || {};
      var vs = Neo.status.modules.visual || {};
      if (p) {
        nameRow.set(p.name || '–');
        worldRow.set(p.world || (Neo.game.world && Neo.game.world.name) || '–');
        posRow.set(p.tileX === null || p.tileX === undefined ? '–' : p.tileX + ', ' + p.tileY);
        gemsRow.set(p.gems);
        slotRow.set(p.slots ? p.slots.used + '/' + p.slots.max : '–');
        var hp = Number(p.hp);
        var maxHp = Number(p.maxHp) || 100;
        hpVal.textContent = isFinite(hp) ? hp + ' / ' + maxHp : '–';
        var pct = isFinite(hp) ? (hp / maxHp) * 100 : 0;
        hpBar.set(pct, pct <= 30 ? '#ef4444' : '');
      } else {
        nameRow.set('–');
        worldRow.set((Neo.game.world && Neo.game.world.name) || '–');
        posRow.set('–');
        gemsRow.set('–');
        slotRow.set('–');
        hpVal.textContent = '–';
      }

      socket.set(Neo.net.stats.hooked ? 'hooked · ' + Neo.net.stats.messages + ' msgs' : 'not hooked');
      camera.set(vs.exact ? 'locked · ' + (vs.zoom || 1) + 'x' : 'centred fallback');
      drops.set(sc.drops ? sc.drops.count + ' stacks / ' + sc.drops.total + ' items' : '–');
      focus.set(Neo.focus && Neo.focus.active() ? 'faked (tab-safe)' : 'normal');
      scans.set(Neo.config.scanner.on ? 'reading the socket' : 'switched off');
    });
  }

  // ---------------------------------------------------------------- visuals

  function sectionVisuals(body) {
    var head = card('Overlay', 'eye', 'violet',
      'An overlay canvas above the game: ESP boxes, per-category tracers, block highlights. The game is never drawn into.', true);
    var counts = statsRow('boxes', 'tracers', 'locks', 'keys');
    head.body.appendChild(counts);
    var legend = h('div', 'nt-legend');
    var colors = (Neo.visual && Neo.visual.colors) || {};
    [['lock', 'locks'], ['key', 'keys'], ['chest', 'chests'], ['hazard', 'hazards'], ['picked', 'type'], ['select', 'selection']].forEach(function (pair) {
      if (!colors[pair[0]]) return;
      var s = h('span');
      var sw = h('i');
      sw.style.background = colors[pair[0]];
      s.appendChild(sw);
      s.appendChild(h('span', '', pair[1]));
      legend.appendChild(s);
    });
    head.body.appendChild(legend);
    var headNote = note('overlay on');
    head.body.appendChild(headNote);
    head.body.appendChild(toggleRow('Visual engine', 'visual.on',
      'the whole overlay; nothing is drawn while this is off',
      'Master switch for the overlay. The scanner can keep running while the overlay is hidden.'));
    body.appendChild(head);

    // --------------------------------------------------------- esp + tracers
    var esp = card('ESP & tracers', 'radar', 'cyan',
      'One switch per category, plus an independent box and line switch for each.', true);
    esp.body.appendChild(espRow('Players', 'visual.players', 'visual.espPlayers', 'visual.tracerPlayers',
      'other players · box and line',
      'Master switch for the player layer. "box" outlines the body, "line" draws a tracer from you.'));
    esp.body.appendChild(espRow('Entities', 'visual.entities', 'visual.espEntities', 'visual.tracerEntities',
      'NPCs and monsters · box and line',
      'Master switch for NPCs and monsters. The scanner must have entities on.'));
    esp.body.appendChild(espRow('Drops', 'visual.drops', 'visual.espDrops', 'visual.tracerDrops',
      'item stacks on the ground · box and line',
      'Master switch for dropped item stacks. The scanner must have drops on.'));
    esp.body.appendChild(espRow('Keys', 'visual.keys', 'visual.espKeys', 'visual.tracerKeys',
      'dungeon keys · box and line',
      'Master switch for dungeon keys. Also controls the block filter that highlights them.'));
    esp.body.appendChild(espRow('Chests', 'visual.chests', 'visual.espChests', 'visual.tracerChests',
      'chests and relic caches · box and line',
      'Master switch for chests. Also controls the block filter that highlights them.'));
    esp.body.appendChild(toggleRow('Butterflies', 'visual.butterflies',
      'tracer to every ticked species',
      'Draws a tracer to each butterfly whose species chip is ticked below.'));
    esp.body.appendChild(toggleRow('Block highlights', 'visual.blocks',
      'locks, hazards, water, keys, chests and the type you picked',
      'Draws a coloured box around every matching block in view.'));
    esp.body.appendChild(toggleRow('Tracers (all)', 'visual.tracers',
      'master switch for every line',
      'Turning this off hides every tracer at once while keeping the boxes.'));
    esp.body.appendChild(toggleRow('Labels on the overlay', 'visual.labels',
      'names and tile distances',
      'Names and tile distances next to boxes and tracer ends.'));
    body.appendChild(esp);

    // --------------------------------------------------------- block filters
    var blocks = card('Block filters', 'target', null, 'Which blocks the highlight layer looks for.');
    blocks.body.appendChild(toggleRow('Locks', 'visual.locks', null, 'World locks, area locks and every *_LOCK block.'));
    blocks.body.appendChild(toggleRow('Hazards', 'visual.hazards', null, 'Lava, spikes, fire, beehives and other damage blocks.'));
    blocks.body.appendChild(toggleRow('Water', 'visual.water', null, 'Every tile with water in it.'));
    var pickRow = h('div', 'nt-row');
    pickRow.appendChild(h('div', 'nt-lbl', 'Highlight one type'));
    var select = document.createElement('select');
    select.className = 'nt-input';
    select.appendChild(new Option('none', ''));
    pickRow.appendChild(select);
    tip(pickRow, 'Highlights every block of one type across the world, e.g. DIAMOND_ORE.');
    blocks.body.appendChild(pickRow);
    var btns = h('div', 'nt-btns');
    var pickBtn = button('Pick tiles', '', function () {
      Neo.save({ visual: { pickMode: !Neo.config.visual.pickMode } });
      refresh();
    }, 'Click tiles in the world to highlight them; alt+click learns the block type.');
    btns.appendChild(pickBtn);
    btns.appendChild(button('Clear picks', '', function () {
      if (Neo.visual) Neo.visual.clear();
    }, 'Forget every tile you highlighted.'));
    blocks.body.appendChild(btns);
    var hints = note('click a tile in pick mode · alt+click highlights that type everywhere');
    blocks.body.appendChild(hints);
    refreshPickedOptions(select);
    select.addEventListener('change', function () {
      Neo.save({ visual: { picked: select.value } });
    });
    body.appendChild(blocks);

    // --------------------------------------------------------- feel
    var feel = card('Feel & info', 'sun', null, 'Range, intensity and the extra read-outs.');
    feel.body.appendChild(slider('Radar range', 'visual.range', 8, 120, 2, ' tiles',
      'How far away a target may be before its tracer becomes a screen-edge arrow.'));
    feel.body.appendChild(slider('Fill opacity', 'visual.opacity', 0.15, 1, 0.05, '',
      'How strong the fill inside a highlighted block is.'));
    feel.body.appendChild(toggleRow('Show Hitboxes', 'visual.hitboxes',
      'exact body rectangles for every entity',
      'Draws a dashed rectangle around the true body of the player and every entity.'));
    feel.body.appendChild(toggleRow('Show Names', 'visual.showNames',
      'names on the ESP boxes',
      'Draws the entity or item name above its box.'));
    feel.body.appendChild(toggleRow('Show item ids', 'visual.showItemIds',
      'append the block/item id to the name',
      'Adds the internal id next to every labelled box, useful when building a farm plan.'));
    feel.body.appendChild(toggleRow('Coordinates at the mouse', 'visual.mouseCoords',
      'tile x, y and the block name under the cursor',
      'Draws the tile coordinate and block name next to the mouse while it is over the game.'));
    feel.body.appendChild(toggleRow('Fullbright', 'visual.fullbright',
      'removes the dungeon darkness',
      'Skips the dark light-mask the client blends over dungeon worlds, so you see the whole room.'));
    body.appendChild(feel);

    // --------------------------------------------------------- world data
    var data = card('World data · scanner', 'radar', 'cyan',
      'The scanner is the data source for every ESP layer. These lists show what it sees.', true);
    data.body.appendChild(toggleRow('Scanner', 'scanner.on',
      'read drops, butterflies, players, NPCs and monsters',
      'The overlay cannot trace what the scanner does not collect.'));
    data.body.appendChild(toggleRow('Drops', 'scanner.drops', null, 'Aggregates item stacks on the ground by type.'));
    data.body.appendChild(toggleRow('Butterflies', 'scanner.butterflies', null, 'Tracks butterflies from the socket snapshot and position batches.'));
    data.body.appendChild(toggleRow('Players', 'scanner.players', 'other players in this world',
      'Reads the other players out of the game state, with their live positions.'));
    data.body.appendChild(toggleRow('NPCs and monsters', 'scanner.entities', null, 'Tracks NPCs and monsters from the socket.'));
    data.body.appendChild(toggleRow('Only ultra-rare butterflies', 'scanner.rareOnly', null, 'Keeps only the ultra-rare tier in the lists and tracers.'));
    var chips = h('div', 'nt-chips');
    data.body.appendChild(chips);
    renderSpeciesChips(chips);
    var dataStats = statsRow('drops', 'butterflies', 'entities', 'messages');
    data.body.appendChild(dataStats);
    var dataNote = note('entering a world fills this');
    data.body.appendChild(dataNote);
    body.appendChild(data);

    var dropCard = card('Drops in the world', 'bolt', null, 'Stacked by type, nearest first.');
    var dropList = listBox('no drops here');
    dropCard.body.appendChild(dropList);
    body.appendChild(dropCard);

    var bfCard = card('Butterflies', 'bird', null, 'Click a name to focus its tracer.');
    var bfList = listBox('no butterflies nearby');
    bfCard.body.appendChild(bfList);
    body.appendChild(bfCard);

    var entCard = card('Entities', 'world', null, 'Players, NPCs and monsters within range.');
    var entList = listBox('nobody else here');
    entCard.body.appendChild(entList);
    body.appendChild(entCard);

    refreshers.push(function () {
      var st = Neo.status.modules.visual || {};
      var sc = Neo.status.modules.scanner || {};
      var c = st.counts || {};
      counts.boxes[0].set(st.boxes || 0);
      counts.boxes[1].set(st.traced || 0);
      counts.boxes[2].set(c.locks || 0);
      counts.boxes[3].set(c.keys || 0);
      pickBtn.classList.toggle('primary', !!Neo.config.visual.pickMode);
      pickBtn.textContent = Neo.config.visual.pickMode ? 'Picker on' : 'Pick tiles';
      headNote.set(Neo.config.visual.on
        ? (st.exact ? 'camera locked to the game' : 'camera fallback (centred)') +
          (st.fullbright ? ' · fullbright' : '') +
          (st.zoomOut > 1 ? ' · zoom ' + st.zoomOut + 'x' : '') +
          (st.mouseCoords ? ' · mouse coords' : '')
        : 'overlay hidden', false);
      var worldName = (Neo.game.world && Neo.game.world.name) || '';
      if (select.dataset.world !== worldName) {
        select.dataset.world = worldName;
        refreshPickedOptions(select);
      }
      if (select.value !== (Neo.config.visual.picked || '') && !select.dataset.busy) select.value = Neo.config.visual.picked || '';
      renderSpeciesChips(chips);

      var bf = sc.butterflies || {};
      dataStats.boxes[0].set(sc.drops ? sc.drops.total : 0);
      dataStats.boxes[1].set(bf.shown === undefined ? '0/0' : bf.shown + '/' + bf.total);
      dataStats.boxes[2].set(sc.entities ? sc.entities.total : 0);
      dataStats.boxes[3].set(sc.messages || 0);
      dataNote.set(!Neo.config.scanner.on ? 'the scanner is switched off: nothing is tracked'
        : bf.total ? bf.total + ' butterflies tracked, ' + (bf.mapped || 0) + ' linked to a live batch' +
          (bf.nearest === null || bf.nearest === undefined ? '' : ', nearest ' + bf.nearest + 't') +
          (bf.age >= 0 ? ', last batch ' + bf.age + 's ago' : ', no batch yet')
        : (bf.age >= 0 ? 'no butterflies in this world (a batch arrived ' + bf.age + 's ago)'
          : 'no butterfly data yet — join a world with butterflies'),
        !Neo.config.scanner.on);

      dropList.fill((sc.topDrops || []).map(function (g) {
        return listRow([
          h('span', 'grow', g.name),
          h('span', 'cnt', 'x' + g.total),
          h('span', 'dim', g.dist === null || g.dist === undefined ? '?' : g.dist + 't')
        ]);
      }));

      bfList.fill((sc.list || []).map(function (b) {
        var row = listRow([], b.tier === 'ultra-rare' ? 'locked' : '');
        if (b.sprite) {
          var img = document.createElement('img');
          img.src = b.sprite;
          img.alt = '';
          row.appendChild(img);
        }
        var name = h('span', 'grow', b.name);
        name.addEventListener('click', function () {
          if (Neo.scan) Neo.scan.focus(b.id);
        });
        row.appendChild(name);
        row.appendChild(h('span', 'dim', b.dist === null ? '?' : b.dist + 't'));
        return row;
      }));

      entList.fill((sc.entityList || []).map(function (e) {
        return listRow([
          h('span', 'grow', e.name),
          h('span', 'dim', e.kind),
          h('span', 'dim', e.dist === null ? '?' : e.dist + 't')
        ]);
      }));
    });
  }

  function refreshPickedOptions(select) {
    var world = Neo.game.read(false).world;
    var seen = {};
    var list = [];
    if (world && Array.isArray(world.blocks)) {
      for (var y = 0; y < world.blocks.length; y += 1) {
        var row = world.blocks[y];
        if (!Array.isArray(row)) continue;
        for (var x = 0; x < row.length; x += 1) {
          var t = row[x] && row[x].type;
          if (!t || t === 'AIR' || seen[t]) continue;
          seen[t] = 1;
          list.push(t);
        }
      }
    }
    list.sort();
    if (list.length > 60) list = list.slice(0, 60);
    var current = Neo.config.visual.picked || '';
    select.textContent = '';
    select.appendChild(new Option('none', ''));
    list.forEach(function (type) {
      select.appendChild(new Option(Neo.tileName(type), type));
    });
    select.value = seen[current] ? current : '';
  }

  function renderSpeciesChips(host) {
    var list = typeof NEO_BUTTERFLIES !== 'undefined' ? NEO_BUTTERFLIES : [];
    if (!host) return;
    if (host.dataset.count === String(list.length) && host.dataset.state === String(Neo.config.scanner.species)) return;
    host.dataset.count = String(list.length);
    host.dataset.state = String(Neo.config.scanner.species);
    host.textContent = '';
    list.forEach(function (sp) {
      var chip = h('div', 'nt-chip' + (Neo.config.scanner.species[sp.idx] ? '' : ' off') +
        (sp.tier === 'ultra-rare' ? ' rare' : ''));
      if (sp.sprite) {
        var img = document.createElement('img');
        img.src = sp.sprite;
        img.alt = '';
        chip.appendChild(img);
      }
      var sw = h('span', 'sw');
      sw.style.background = (sp.colors && sp.colors[2]) || '#64748b';
      chip.appendChild(sw);
      chip.appendChild(h('span', '', sp.name.split(' ')[0]));
      tip(chip, sp.name + (sp.tier ? ' · ' + sp.tier : '') + ' — click to include or exclude it.');
      chip.addEventListener('click', function () {
        var next = Neo.config.scanner.species.slice();
        next[sp.idx] = !next[sp.idx];
        Neo.save({ scanner: { species: next } });
        host.dataset.state = '';
        renderSpeciesChips(host);
      });
      host.appendChild(chip);
    });
  }

  // ---------------------------------------------------------------- farm

  function sectionFarm(body) {
    // --------------------------------------------------------- fishing
    var fish = card('Auto fishing', 'fish', 'violet',
      'Fight simulation, rod/bait handling and bag sweeping. The server is still the authority.', true);
    var phase = kv('Phase');
    var stats = statsRow('caught', 'gems', 'casts', 'slots');
    fish.body.appendChild(phase);
    fish.body.appendChild(stats);
    var err = note('waiting for the game');
    fish.body.appendChild(err);
    var recent = listBox('no catches yet');
    fish.body.appendChild(recent);
    var fishBtns = h('div', 'nt-btns');
    var fishStart = button('Start fishing', 'primary', function () {
      Neo.save({ master: true, fishing: { on: true } });
      refresh();
    }, 'Cast into the nearest water and keep fishing.');
    var fishStop = button('Stop', 'danger', function () {
      if (Neo.actions) Neo.actions.stopFishing();
      Neo.save({ fishing: { on: false } });
      refresh();
    }, 'Stop fishing and release the keys.');
    fishBtns.appendChild(fishStart);
    fishBtns.appendChild(fishStop);
    fish.body.appendChild(fishBtns);

    fish.body.appendChild(toggleRow('Walk to the bank', 'fishing.walk',
      'stand on the block next to the pond instead of casting from range',
      'The bot walks to a dry tile beside the water — a platform or bank with ground under it — and casts from there.'));
    fish.body.appendChild(toggleRow('Discard everything but rod & bait', 'fishing.dropWhenFull',
      'when the bag fills, every fish and block stack is thrown out',
      'On a full bag the bot drops every stack except the fishing rod and the bait, one stack per confirmed drop.'));
    fish.body.appendChild(toggleRow('Swim out of water', 'move.swimEscape',
      'swim to the nearest bank instead of hopping in place',
      'If the player ends up in the pond, steer to the closest dry shore instead of holding jump forever.'));
    fish.body.appendChild(slider('Cast range', 'fishing.rangeTiles', 2, 8, 0.5, ' tiles',
      'How far the bot looks for water it can cast into.'));
    fish.body.appendChild(slider('Stop distance at the bank', 'fishing.standOffTiles', 0.8, 4, 0.2, ' tiles',
      'How close to the water the bot stands before casting.'));
    fish.body.appendChild(slider('Search radius for water', 'fishing.walkSearchTiles', 20, 400, 10, ' tiles',
      'How far it may walk to find a pond that has a reachable bank.'));
    fish.body.appendChild(slider('Pause between casts', 'fishing.idleBetweenCastsMs', 300, 4000, 100, ' ms',
      'Idle time after a catch or a loss before the next cast.'));
    fish.body.appendChild(textBox('Force bait (empty = best)', 'fishing.bait', 'FISHING_BAIT_RARE',
      'Always use this bait type; leave empty to pick the best bait in the bag.'));
    body.appendChild(fish);

    // --------------------------------------------------------- smart farm
    var farm = card('Smart farm', 'seed', 'cyan',
      'Fill a processing row → break it in reverse → collect/unload → repeat until only seeds remain → sow tier by tier. A separate tier is reserved near the barn; unload at 200 items. Foundations are protected.', true);
    var farmStats = statsRow('planted', 'ready', 'plantable', 'seeds');
    farm.body.appendChild(farmStats);
    var farmNote = note('choose a seed; platforms and the barn depot are detected automatically');
    farm.body.appendChild(farmNote);
    var modeRow = h('label', 'nt-row nt-toggle');
    modeRow.appendChild(h('span', 'nt-row-t', 'Full platform recycling cycle'));
    var modeSwitch = h('span', 'nt-switch');
    var modeInput = document.createElement('input');
    modeInput.type = 'checkbox';
    modeInput.setAttribute('aria-label', 'Full platform recycling cycle');
    modeInput.addEventListener('change', function () {
      Neo.save({ farm: { mode: modeInput.checked ? 'recycle' : 'simple' } });
    });
    modeSwitch.appendChild(modeInput);
    modeSwitch.appendChild(h('i'));
    modeRow.appendChild(modeSwitch);
    modeRow.sync = function () { modeInput.checked = Neo.config.farm.mode === 'recycle'; };
    modeRow.sync();
    farm.body.appendChild(modeRow);
    var setupButtons = h('div', 'nt-btns');
    setupButtons.appendChild(button('Rescan platforms + depot', '', function () {
      var ok = Neo.farm && Neo.farm.autoPlan();
      var status = Neo.farmCycle && Neo.farmCycle.status();
      farmNote.set(ok ? status && status.note || 'Platforms and depot detected.' :
        status && (status.setupError || status.error) || 'Waiting for the game world.', !ok);
      refresh();
    }, 'Automatically find a clear BARN_BLOCK and work cells above WOODEN_PLATFORM. No map painting is needed. Stops the farm first.'));
    farm.body.appendChild(setupButtons);
    var depotLine = kv('Drop depot');
    farm.body.appendChild(depotLine);

    var seedRow = h('div', 'nt-row');
    seedRow.appendChild(h('div', 'nt-lbl', 'Seed'));
    var seedInp = document.createElement('input');
    seedInp.className = 'nt-input';
    seedInp.placeholder = 'WOODEN_PLATFORM_SEED';
    seedInp.setAttribute('list', 'neo-seed-list');
    seedInp.spellcheck = false;
    var seedList = document.createElement('datalist');
    seedList.id = 'neo-seed-list';
    seedRow.appendChild(seedInp);
    seedRow.appendChild(seedList);
    farm.body.appendChild(seedRow);
    tip(seedRow, 'The seed item the bot plants. Pick one from the list or type any item id ending in _SEED. The grown block is derived automatically (e.g. BARLEY_SEED → BARLEY).');
    seedInp.addEventListener('change', function () {
      var value = String(seedInp.value || '').trim().toUpperCase();
      seedInp.value = value;
      Neo.save({ farm: { seedType: value, grownType: '' } });
      refresh();
    });

    var grownRow = h('div', 'nt-row');
    grownRow.appendChild(h('div', 'nt-lbl', 'Grows into'));
    var grownInp = document.createElement('input');
    grownInp.className = 'nt-input';
    grownInp.placeholder = 'auto from the seed id';
    grownInp.setAttribute('list', 'neo-grown-list');
    grownInp.spellcheck = false;
    var grownList = document.createElement('datalist');
    grownList.id = 'neo-grown-list';
    grownRow.appendChild(grownInp);
    grownRow.appendChild(grownList);
    farm.body.appendChild(grownRow);
    tip(grownRow, 'The block the seed grows into. Leave it empty and the bot strips _SEED from the seed id. Set it when a crop grows into a differently named block.');
    grownInp.addEventListener('change', function () {
      var value = String(grownInp.value || '').trim().toUpperCase();
      grownInp.value = value;
      Neo.save({ farm: { grownType: value } });
      refresh();
    });

    farm.body.appendChild(textBox('Growth fallback (milliseconds)', 'farm.growMs', '178000',
      'The full cycle checks server tree metadata before harvesting. Capture also reads growTime from existing matching trees.'));
    farm.body.appendChild(slider('Capture radius', 'farm.captureRadius', 4, 200, 2, ' tiles',
      'Select nearby platform rows within this radius; each connected horizontal row is captured to its full width. Separate distant islands are not included.'));
    farm.body.appendChild(slider('Drop overflow above', 'farm.dropThreshold', 40, 800, 10, ' seeds',
      'When the bag holds more seeds than this, the bot walks to a drop tile and throws the surplus.'));
    farm.body.appendChild(slider('Keep seeds in the bag', 'farm.keepSeeds', 0, 200, 5, ' seeds',
      'How many seeds stay after an overflow drop — the same idea as the community lava farm keeping 40.'));
    farm.body.appendChild(toggleRow('Drop when the bag is full', 'farm.dropWhenFull',
      'walk to a drop tile and empty the overflow instead of stalling',
      'Keeps the harvest loop running in public worlds where a full bag would otherwise block planting.'));
    farm.body.appendChild(toggleRow('Pick items up', 'farm.pickup',
      'collect the drops after a harvest',
      'Sweeps the items dropped by a harvest into the bag.'));
    farm.body.appendChild(toggleRow('Auto-start with the plan', 'farm.autoResume',
      'resume after a world change or a reload',
      'Keeps the farm running across short interruptions instead of stopping at the first world join.'));

    var farmBtns = h('div', 'nt-btns');
    var farmStart = button('Start farm', 'primary', function () {
      if (Neo.farm) Neo.farm.start();
      refresh();
    }, 'Stop fishing (the keys conflict) and run the farm plan.');
    var farmStop = button('Stop', 'danger', function () {
      if (Neo.farm) Neo.farm.stop();
      refresh();
    }, 'Stop farming and release the keys.');
    farmBtns.appendChild(farmStart);
    farmBtns.appendChild(farmStop);
    farm.body.appendChild(farmBtns);
    body.appendChild(farm);

    // --------------------------------------------------------- world cleaner
    var clean = card('World cleaner', 'trash', 'violet',
      'Sweeps the world top-to-bottom and left-to-right. Hazards are broken only from within reach (3 tiles), so the bot never walks into lava; blocks you marked safe are kept.', true);
    var cleanStats = statsRow('broken', 'lava', 'dropped', 'left');
    clean.body.appendChild(cleanStats);
    var cleanPhase = kv('Phase');
    clean.body.appendChild(cleanPhase);
    var cleanNote = note('idle');
    clean.body.appendChild(cleanNote);
    var cleanBtns = h('div', 'nt-btns');
    var cleanStart = button('Start cleaning', 'primary', function () {
      if (Neo.cleaner) Neo.cleaner.start();
      refresh();
    }, 'Stop fishing, queue every breakable block and clear the world.');
    var cleanStop = button('Stop', 'danger', function () {
      if (Neo.cleaner) Neo.cleaner.stop();
      refresh();
    }, 'Stop the cleaner and release the keys.');
    var cleanRebuild = button('Rebuild queue', '', function () {
      if (Neo.cleaner) Neo.cleaner.rebuild();
      refresh();
    }, 'Read the current world again and queue the remaining blocks.');
    cleanBtns.appendChild(cleanStart);
    cleanBtns.appendChild(cleanStop);
    cleanBtns.appendChild(cleanRebuild);
    clean.body.appendChild(cleanBtns);
    clean.body.appendChild(toggleRow('Break lava when close', 'cleaner.lavaFirst',
      'hit hazards within 3 tiles before the rest',
      'A hazard inside the reach radius (3 tiles) is punched before any other block, so nearby lanes are safe. Hazards further away are never walked to: the sweep reaches them naturally, and leftovers are reported instead of looping.'));
    clean.body.appendChild(toggleRow('Top-down sweep', 'cleaner.topDown',
      'clear from the top row down, left to right',
      'Removes high blocks first so falling blocks cannot land on the player during the sweep.'));
    clean.body.appendChild(toggleRow('Drop when the bag is full', 'cleaner.dropWhenFull',
      'throw the haul instead of stopping',
      'Empties the bag (keeping the tools below) whenever it fills up.'));
    clean.body.appendChild(toggleRow('Pick items up', 'cleaner.pickup',
      'collect drops as the world is cleared',
      'Sweeps nearby drops into the bag after each broken block.'));
    clean.body.appendChild(textBox('Never break (regex)', 'cleaner.preserve', 'BEDROCK|(^|_)LOCK|PORTAL',
      'Block ids matching this regular expression are never queued. Anchor short words so BLOCK does not match LOCK.'));
    clean.body.appendChild(textBox('Never drop (regex)', 'cleaner.keep', 'FISHING_ROD|BAIT',
      'Item ids matching this expression stay in the bag when it is emptied.'));
    clean.body.appendChild(textBox('Blocks per tick', 'cleaner.blocksPerTick', '1',
      'Number of blocks to break per sweep tick. Higher values speed up clearing but may leave tougher blocks for the next tick. Default: 1.'));

    clean.body.appendChild(textBox('Sweep style', 'cleaner.sweepStyle', '0',
      '0: top-down left-to-right (default)\n1: staircase diagonal (top-left to bottom-right)\n2: column-by-column (left-to-right, top-to-bottom per column)'));

    body.appendChild(clean);

    // --------------------------------------------------------- refresh
    var seedSig = '';
    refreshers.push(function () {
      var st = Neo.status.modules.fishing || {};
      phase.set(st.phase || (Neo.config.fishing.on ? 'starting' : 'off'));
      var s = st.stats || {};
      stats.boxes[0].set(s.catches);
      stats.boxes[1].set(s.gems !== undefined ? s.gems : st.gems || 0);
      stats.boxes[2].set(s.casts);
      stats.boxes[3].set(st.slots ? st.slots.used + '/' + st.slots.max : '–');
      err.set(st.error || (Neo.config.fishing.on
        ? (st.walking ? 'walking to ' + st.walking.tileX + ',' + st.walking.tileY
          : st.lastFish && st.lastFish.value ? 'last: ' + Neo.tileName(st.lastFish.type) + ' +' + st.lastFish.value + 'g'
            : st.bait ? 'bait ' + st.bait + ' x' + (st.baitCount || 0) : 'no bait')
        : 'switched off'), !!st.error);
      var fishRows = (st.recent || []).slice(0, 6).map(function (r) {
        return listRow([
          h('span', 'grow', r.type ? Neo.tileName(r.type) : (r.reason || 'lost')),
          h('span', 'cnt', r.ok ? '+' + (r.gems || 0) + 'g' : ''),
          h('span', 'dim', r.ok ? 'caught' : 'lost')
        ], r.ok ? 'free' : 'locked');
      });
      recent.fill(fishRows);
      fishStart.disabled = !!Neo.config.fishing.on;
      fishStop.disabled = !Neo.config.fishing.on;

      // smart farm
      var fs = Neo.status.modules.farm || {};
      farmStats.boxes[0].set(fs.planted || 0);
      farmStats.boxes[1].set(fs.grown || 0);
      farmStats.boxes[2].set(fs.plantable || 0);
      farmStats.boxes[3].set(fs.seeds || 0);
      farmNote.set(fs.error || (fs.mode === 'recycle'
        ? (fs.phase || 'idle') + ' · ' + (fs.note || '') + ' · blocks ' + (fs.blocks || 0) +
          (fs.processingRow != null ? ' · processing Y=' + fs.processingRow + ' (' + fs.processingCells +
            ' cells) · planting ' + fs.plantingCells + (fs.sharedTier ? ' · shared tier' : '') : '')
        : fs.note) ||
        (Neo.config.farm.on
          ? (fs.phase || 'idle') + (fs.dropSpot ? ' · dump at ' + fs.dropSpot.x + ',' + fs.dropSpot.y : '') +
            (fs.bag ? ' · bag ' + fs.bag.used + '/' + fs.bag.max : '')
          : 'choose a seed and start; platforms and depot are detected automatically'), !!fs.error);
      var depot = Neo.farmCycle && Neo.farmCycle.depotStatus ? Neo.farmCycle.depotStatus() : null;
      depotLine.set(depot && depot.selected
        ? 'BARN_BLOCK ' + depot.selected.x + ',' + depot.selected.y +
          ' · ' + depot.available + '/' + depot.found + ' clear'
        : depot && depot.error || 'Waiting for the world grid');
      farmStart.disabled = !!Neo.config.farm.on;
      farmStop.disabled = !Neo.config.farm.on;

      var data = null;
      if (Neo.farm && active === 'farm') {
        try {
          data = Neo.farm.analyze(false);
        } catch (e) {
          data = null;
        }
      }
      var seeds = data ? data.seeds.slice() : [];
      var known = {};
      seeds.forEach(function (sd) { known[sd.type] = true; });
      // the item catalog knows every *_SEED even when the bag snapshot arrives late
      if (typeof NEO_ITEM_NAMES !== 'undefined') {
        Object.keys(NEO_ITEM_NAMES).forEach(function (type) {
          if (!/_SEED$/.test(type) || known[type]) return;
          known[type] = true;
          seeds.push({ type: type, count: 0 });
        });
      }
      if (data && Array.isArray(data.types)) {
        data.types.forEach(function (type) {
          if (!/_SEED$/.test(type) || known[type]) return;
          known[type] = true;
          seeds.push({ type: type, count: 0 });
        });
      }
      var currentSeed = String(Neo.config.farm.seedType || '').toUpperCase();
      var sig = (data ? data.world : '') + '|' + seeds.map(function (sd) {
        return sd.type + ':' + sd.count;
      }).join(',');
      if (sig !== seedSig) {
        seedSig = sig;
        seedList.textContent = '';
        seeds.forEach(function (sd) {
          var opt = document.createElement('option');
          opt.value = sd.type;
          opt.textContent = Neo.tileName(sd.type) + (sd.count ? ' x' + sd.count : '');
          seedList.appendChild(opt);
        });
        grownList.textContent = '';
        var blockTypes = typeof NEO_ITEM_NAMES !== 'undefined' ? Object.keys(NEO_ITEM_NAMES)
          : (data && Array.isArray(data.types) ? data.types : []);
        blockTypes.filter(function (type) {
          return !/_SEED$/.test(type);
        }).slice(0, 900).forEach(function (type) {
          var opt = document.createElement('option');
          opt.value = type;
          opt.textContent = Neo.tileName(type);
          grownList.appendChild(opt);
        });
      }
      if (document.activeElement !== seedInp) seedInp.value = currentSeed;
      if (document.activeElement !== grownInp) grownInp.value = Neo.config.farm.grownType || '';
      grownInp.placeholder = currentSeed
        ? 'auto: ' + Neo.tileName(currentSeed.replace(/_?SEED$/, ''))
        : 'auto from the seed id';

      // cleaner
      var cs = Neo.status.modules.cleaner || {};
      cleanStats.boxes[0].set(cs.stats ? cs.stats.broken : 0);
      cleanStats.boxes[1].set(cs.stats ? cs.stats.lava : 0);
      cleanStats.boxes[2].set(cs.stats ? cs.stats.dropped : 0);
      cleanStats.boxes[3].set(cs.remaining || 0);
      cleanPhase.set(cs.phase || (Neo.config.cleaner.on ? 'starting' : 'idle'));
      cleanNote.set(cs.error || (cs.note || (Neo.config.cleaner.on
        ? (cs.bag ? 'bag ' + cs.bag.used + '/' + cs.bag.max : 'clearing')
        : 'idle')) +
        (cs.stats && cs.stats.failed ? ' · ' + cs.stats.failed + ' unreachable' : '') +
        (cs.stats && cs.stats.leftHazard ? ' · ' + cs.stats.leftHazard + ' hazard out of reach' : ''), !!cs.error);
      cleanStart.disabled = !!Neo.config.cleaner.on;
      cleanStop.disabled = !Neo.config.cleaner.on;

    });
  }

  // ---------------------------------------------------------------- misc

  function sectionMisc(body) {
    var recorder = card('Action recorder', 'boot', 'cyan',
      'Click "Record from entry", then enter a world and perform the cycle manually. The recorder only observes: map, movement, actions, inventory and server responses. Up to 15 minutes, no chat or tokens.', true);
    var recorderNote = note('Not recording');
    recorder.body.appendChild(recorderNote);
    var recorderButtons = h('div', 'nt-btns');
    recorderButtons.appendChild(button('Record from entry', '', function () {
      if (Neo.recorder) Neo.recorder.arm();
      refresh();
    }, 'Start from the next world entry. The previous recording is replaced only after entry. Reloading the page cancels the wait.'));
    recorderButtons.appendChild(button('Stop recording', '', function () {
      if (Neo.recorder) Neo.recorder.stop();
      refresh();
    }));
    var saveRecording = button('Download recording JSON', '', function () {
      if (Neo.recorder) Neo.recorder.download();
    });
    recorderButtons.appendChild(saveRecording);
    recorder.body.appendChild(recorderButtons);
    body.appendChild(recorder);
    refreshers.push(function () {
      var st = Neo.recorder && Neo.recorder.status();
      recorderNote.set(!st ? 'Unavailable' : st.armed ? 'Waiting for world entry...' :
        (st.recording ? 'Recording' : 'Stopped') + ' · ' + st.world + ' · ' +
        Math.floor(st.durationMs / 1000) + ' s · ' + st.events + ' events · ' +
        st.samples + ' frames' + (st.reason ? ' · ' + st.reason : ''));
      saveRecording.disabled = !st || !st.events;
    });
    // --------------------------------------------------------- parkour
    var parkour = card('Parkour', 'boot', 'cyan',
      'Walk to a tile you pick: gaps and platforms are crossed with single and double jumps, and the route never enters lava or spikes.', true);
    var pkStats = statsRow('phase', 'step', 'goal');
    parkour.body.appendChild(pkStats);
    var pkNote = note('pick a goal tile, then start');
    parkour.body.appendChild(pkNote);
    var pkBtns = h('div', 'nt-btns');
    var pkPick = button('Pick goal', '', function () {
      if (Neo.parkour) Neo.parkour.pick();
      refresh();
    }, 'Arm the world click: every click then moves the goal, Esc switches it off.');
    pkBtns.appendChild(pkPick);
    var pkStart = button('Start', 'primary', function () {
      if (Neo.parkour) Neo.parkour.start();
      refresh();
    }, 'Plan a route to the picked tile and walk it.');
    pkBtns.appendChild(pkStart);
    var pkStop = button('Stop', 'danger', function () {
      if (Neo.parkour) Neo.parkour.stop();
      refresh();
    }, 'Stop walking and release the movement keys.');
    pkBtns.appendChild(pkStop);
    parkour.body.appendChild(pkBtns);
    parkour.body.appendChild(note('One-way platforms: jump through upwards; S to descend. Platform routing is always enabled.'));
    parkour.body.appendChild(toggleRow('Debug movement data', 'move.debug',
      'walk target, jump state and swim exit in the status',
      'Adds the current walk target and jump bookkeeping to the status.'));
    body.appendChild(parkour);

    // --------------------------------------------------------- finder
    var found = card('World finder', 'world', 'violet',
      'Walks short world names, joins each one and says whether it is free or locked.', true);
    var cand = h('div', '', '--');
    cand.style.cssText = 'font:800 20px/1.1 ui-monospace,SFMono-Regular,monospace;letter-spacing:.14em;margin:2px 0 0';
    found.body.appendChild(cand);
    var finderNote = note('idle');
    var progress = h('div', 'nt-progress');
    var fill = h('i');
    progress.appendChild(fill);
    found.body.appendChild(progress);
    found.body.appendChild(finderNote);
    var fstats = statsRow('free', 'locked', 'skipped', 'visited');
    found.body.appendChild(fstats);
    var lenSeg = segment([2, 3, 4, 5].map(function (v) {
      return { label: v + '', value: v };
    }), Neo.config.finder.length, function (v) {
      Neo.save({ finder: { length: Number(v), cursor: 0 } });
      refresh();
    }, 'How many characters the searched names have.');
    var lenRow = h('div', 'nt-row');
    lenRow.appendChild(h('div', 'nt-lbl', 'Name length'));
    found.body.appendChild(lenRow);
    found.body.appendChild(lenSeg);
    found.body.appendChild(toggleRow('Digits 0-9', 'finder.digits',
      'names may contain numbers',
      'Include 0-9 in the names the finder tries.'));
    found.body.appendChild(toggleRow('Letters A-Z', 'finder.letters',
      'names may contain letters',
      'Include A-Z in the names the finder tries. At least one of digits/letters stays on.'));
    found.body.appendChild(toggleRow('Random order', 'finder.random',
      'jump to a random name instead of counting up',
      'Picks every next name at random from the whole space instead of walking it in order, so free worlds are found anywhere and the scan is not predictable.'));
    found.body.appendChild(slider('Delay between worlds', 'finder.delayMs', 1200, 15000, 100, ' ms',
      'How long to wait after leaving a world before asking for the next one.'));
    found.body.appendChild(toggleRow('Stay in a free world', 'finder.holdOnFind',
      'stop the scan when a free world is found',
      'When a free world is found the scan stops and the bot stays there.'));
    found.body.appendChild(toggleRow('Keep scanning in the background', 'finder.background',
      'fake focus and visibility while the tab is inactive',
      'Fixes the AFK hang: the finder keeps joining worlds and reading them even when this tab is not focused.'));
    var fbtns = h('div', 'nt-btns');
    var fstart = button('Start', 'primary', function () {
      Neo.save({ master: true, finder: { on: true } });
      refresh();
    }, 'Start walking the name space from the stored cursor.');
    var fstop = button('Stop', 'danger', function () {
      if (Neo.finder) Neo.finder.stop();
      refresh();
    }, 'Stop the scan and stay where you are.');
    fbtns.appendChild(fstart);
    fbtns.appendChild(fstop);
    found.body.appendChild(fbtns);
    var fbtns2 = h('div', 'nt-btns');
    fbtns2.appendChild(button('Reset this length', '', function () {
      if (Neo.finder) Neo.finder.reset(Neo.config.finder.length);
      refresh();
    }, 'Put the cursor back at the first name of this length.'));
    found.body.appendChild(fbtns2);
    body.appendChild(found);

    var recent = card('Recent checks', 'radar', null, 'The last worlds the finder joined.');
    var recentList = listBox('nothing checked yet');
    recent.body.appendChild(recentList);
    body.appendChild(recent);

    var freeCard = card('Free worlds', 'world', null, 'Worlds that were verified as unlocked.');
    var foundList = listBox('no free world yet');
    freeCard.body.appendChild(foundList);
    body.appendChild(freeCard);

    // --------------------------------------------------------- bird
    var bird = card('Neo Bird', 'bird', 'cyan',
      'Autopilot for the NeoPhone flappy game. Set a target record and it stops once the record is reached.', true);
    var bphase = kv('Phase');
    var bstats = statsRow('score', 'best', 'runs', 'confirmed');
    bird.body.appendChild(bphase);
    bird.body.appendChild(bstats);
    var bnote = note('open the Neo Bird app');
    bird.body.appendChild(bnote);
    bird.body.appendChild(slider('Target record (0 = never stop)', 'bird.targetBest', 0, 999, 1, '',
      'The autopilot stops by itself when the best score reaches this number.'));
    var bbtns = h('div', 'nt-btns');
    var bstart = button('Start', 'primary', function () {
      Neo.save({ master: true, bird: { on: true } });
      refresh();
    }, 'Start the autopilot (opens the Neo Bird app if needed).');
    var bstop = button('Stop', 'danger', function () {
      Neo.save({ bird: { on: false } });
      refresh();
    }, 'Stop the autopilot.');
    bbtns.appendChild(bstart);
    bbtns.appendChild(bstop);
    bird.body.appendChild(bbtns);
    bird.body.appendChild(toggleRow('Start a run automatically', 'bird.autoStart', null, 'Tap start as soon as a session is idle.'));
    bird.body.appendChild(toggleRow('Restart after a crash', 'bird.autoRestart', null, 'Start the next run after a collision.'));
    bird.body.appendChild(toggleRow('Open the Neo Bird app', 'bird.autoOpen', 'opens NeoPhone and the game tile',
      'Opens NeoPhone and the Neo Bird tile when the game is not on screen.'));
    bird.body.appendChild(toggleRow('Collect the emoji pickups', 'bird.collectibles', null, 'Steer through the collectibles instead of ignoring them.'));
    bird.body.appendChild(toggleRow('Debug (plan preview)', 'bird.debug', null, 'Publishes the current plan, margin and trajectory.'));
    body.appendChild(bird);

    // --------------------------------------------------------- zoom
    var zoom = card('Unlimited zoom', 'zoom', null,
      'Renders the world into a bigger buffer and lets the browser shrink it: you see far more of the world at once.');
    var zoomSeg = segment([1.5, 2, 3].map(function (v) {
      return { label: v + '×', value: v };
    }), Neo.config.misc.zoomFactor, function (v) {
      Neo.save({ misc: { zoomFactor: Number(v) } });
      Neo.zoom.apply();
      refresh();
    }, 'How far out the world is drawn: 2× shows twice as much world, 3× three times.');
    zoom.body.appendChild(toggleRow('Enable unlimited zoom', 'misc.unlimitedZoom',
      'one size, the whole screen',
      'Enlarges the game canvas backing store while keeping its CSS size, so the client renders much more of the world and the browser scales it down. Clicks inside the game are mapped by the client and may land off while this is on.'));
    zoom.body.appendChild(zoomSeg);
    var zoomNote = note('off');
    zoom.body.appendChild(zoomNote);
    body.appendChild(zoom);

    // --------------------------------------------------------- background
    var bg = card('Background activity', 'sun', 'violet',
      'Lets the finder, farm and cleaner keep running while Neotopia is not the focused tab. Off by default: an idle minimised tab is left completely alone.');
    bg.body.appendChild(toggleRow('Allow background work', 'misc.keepFocused',
      'while the finder, farm or cleaner is running',
      'The game pauses on blur and on a hidden tab. While one of the background-capable modules is active this makes the page report focus and visibility, and drives its frame loop from the toolkit worker ticker. It switches itself off as soon as those modules stop.'));
    bg.body.appendChild(toggleRow('Fake visibility only', 'misc.fakeVisibility',
      'report "visible" without forcing focus',
      'A lighter version: document.visibilityState and hidden report visible, but the focus events are left alone.'));
    bg.body.appendChild(toggleRow('Keep running even when idle', 'misc.forceBackground',
      'always force the tab active, even with no module on',
      'Use this only if you want the game itself simulated while minimised. It costs CPU and is the most common source of a sluggish tab.'));
    var bgNote = note('normal');
    bg.body.appendChild(bgNote);
    var bgBtns = h('div', 'nt-btns');
    bgBtns.appendChild(button('Poke the loop now', '', function () {
      if (Neo.focus) Neo.focus.tick();
      refresh();
    }, 'Run one worker tick immediately, useful right after switching back to the tab.'));
    bg.body.appendChild(bgBtns);
    body.appendChild(bg);

    refreshers.push(function () {
      // parkour
      var pk = Neo.status.modules.parkour || {};
      pkStats.boxes[0].set(pk.on ? (pk.phase || 'walking') : (pk.phase || 'idle'));
      pkStats.boxes[1].set(pk.steps ? (pk.at || 0) + '/' + pk.steps : '–');
      pkStats.boxes[2].set(pk.goal
        ? pk.goal.x + ',' + pk.goal.y + (pk.pick && (pk.pick.x !== pk.goal.x || pk.pick.y !== pk.goal.y)
          ? ' ← ' + pk.pick.x + ',' + pk.pick.y : '')
        : '–');
      pkNote.set(pk.error || (Neo.config.move.parkourPicking
        ? 'picker armed · click any tile to (re)set the goal, Esc to stop'
        : pk.on ? 'walking the route' : 'pick a goal tile, then start'), !!pk.error);
      pkPick.classList.toggle('primary', !!Neo.config.move.parkourPicking);
      pkPick.textContent = Neo.config.move.parkourPicking ? 'Picker on' : 'Pick goal';
      pkStart.disabled = !!pk.on;
      pkStop.disabled = !pk.on;

      // finder
      var st = Neo.status.modules.finder || {};
      var c = st.counters || {};
      cand.textContent = (st.found && !st.running ? st.found : st.cand) || '--';
      var bgOn = Neo.focus && Neo.focus.active();
      finderNote.set(st.note || ((st.running ? 'scanning #' + ((st.cursor || 0) + 1) : 'idle') +
        ' · ' + (st.length || 2) + ' chars · ' + (st.charset || 36) + ' symbols' +
        (st.random ? ' · random' : '') + (bgOn ? ' · background' : '')), false);
      fill.style.width = Math.min(100, st.percent || 0).toFixed(1) + '%';
      fstats.boxes[0].set(c.free || 0);
      fstats.boxes[1].set(c.locked || 0);
      fstats.boxes[2].set((c.rejected || 0) + (c.timeouts || 0));
      fstats.boxes[3].set(c.visited || 0);
      Array.prototype.forEach.call(lenSeg.children, function (b) {
        b.classList.toggle('on', Number(b.dataset.value) === Number(Neo.config.finder.length));
      });
      fstart.disabled = !!st.running;
      fstop.disabled = !st.running;
      recentList.fill((st.recent || []).slice(0, 6).map(function (r) {
        var info = r.info || {};
        var text = r.kind === 'locked'
          ? (info.worldLocked ? 'world locked' + (info.ownerName ? ' by ' + info.ownerName : '')
            : 'locked: ' + (Object.keys(info.lockTypes || {}).join(',') || 'lock'))
          : r.kind === 'free'
            ? 'free · ' + (info.blocks || 0) + ' blocks'
            : r.kind === 'rejected'
              ? String(info.reason || 'no world')
              : 'timeout';
        return listRow([h('span', 'grow', r.name), h('span', 'dim', text)], r.kind);
      }));
      var db = readFinderDb();
      foundList.fill(((db && db.found) || []).slice(0, 8).map(function (f) {
        return listRow([
          h('span', 'grow', f.name),
          h('span', 'dim', (f.length || '?') + ' chars'),
          h('span', 'dim', new Date(f.at).toLocaleTimeString())
        ], 'free');
      }));

      // bird
      var bs = Neo.status.modules.bird || {};
      var bstat = bs.stats || {};
      bphase.set(bs.phase || 'idle');
      bstats.boxes[0].set(bs.live && bs.live.state === 'playing' ? bs.live.score : bstat.lastScore);
      bstats.boxes[1].set(bstat.best);
      bstats.boxes[2].set(bstat.sessions);
      bstats.boxes[3].set(bstat.confirmed);
      var target = Number(Neo.config.bird.targetBest) || 0;
      bnote.set(bs.error || bs.note ||
        (target ? 'target ' + target + ' · best ' + (bstat.best || 0) : 'no target record'),
        !!bs.error);
      bstart.disabled = !!bs.running;
      bstop.disabled = !bs.running;

      // zoom
      var zoomOn = !!Neo.config.misc.unlimitedZoom;
      zoomNote.set(zoomOn
        ? 'canvas buffer ' + Neo.zoom.factor() + '× · reload after changing if the game looks odd'
        : 'off', false);
      Array.prototype.forEach.call(zoomSeg.children, function (b) {
        b.classList.toggle('on', Number(b.dataset.value) === Number(Neo.config.misc.zoomFactor));
      });

      // background activity
      var running = !!((Neo.config.finder && Neo.config.finder.on) || (Neo.config.farm && Neo.config.farm.on) ||
        (Neo.config.cleaner && Neo.config.cleaner.on));
      bgNote.set(Neo.focus
        ? (Neo.focus.active()
          ? 'forced visible · ' + (Neo.focus.realHidden && Neo.focus.realHidden() ? 'tab hidden, still running' : 'tab focused')
          : (Neo.config.misc.keepFocused
            ? (running || Neo.config.misc.forceBackground
              ? 'armed · waiting for the tab to lose focus'
              : 'armed · engages only while the finder/farm/cleaner runs')
            : 'off · the game pauses when the tab loses focus'))
        : 'focus module not loaded', false);
    });
  }

  function readFinderDb() {
    var el = document.documentElement;
    var raw = el && el.getAttribute('data-neo-finder-db');
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch (e) {
      return null;
    }
  }

  function sectionSettings(body) {
    var general = card('General', 'gear', null, 'Switches that apply to all of NeoPack.', true);
    general.body.appendChild(toggleRow('Master switch', 'master', 'turns every module off without losing settings',
      'One switch for everything: no module runs while this is off, and every setting is kept.'));
    general.body.appendChild(toggleRow('Keep the tab active in the background', 'misc.keepFocused',
      'fake focus/visibility + worker ticker',
      'The fix for bots that stall when the tab is not focused.'));
    general.body.appendChild(toggleRow('Fake visibility only', 'misc.fakeVisibility', null,
      'Reports the page as visible without forcing focus.'));
    general.body.appendChild(toggleRow('Debug movement data', 'move.debug', null,
      'Puts the walk target and jump state in the status.'));
    body.appendChild(general);

    var hotkeys = card('Controls', 'target', null, 'The keys that matter.', true);
    [
      ['Alt+B', 'show or hide this menu'],
      ['Esc', 'clear search, then hide menu / cancel goal picker'],
      ['Click', 'set a parkour goal while the picker is armed'],
      ['Shift/Alt+click', 'highlight a block type in the world']
    ].forEach(function (pair) {
      var row = h('div', 'nt-kv');
      row.appendChild(h('span', '', pair[0]));
      var v = h('b', '', pair[1]);
      v.style.cssText = 'font-weight:500;color:#8fa3bd;font-size:10.5px;white-space:normal';
      row.appendChild(v);
      hotkeys.body.appendChild(row);
    });
    body.appendChild(hotkeys);

    var proof = card('Diagnostics', 'bolt', null, 'What the page currently sees, plus a way to copy it.', true);
    var lines = h('div', 'nt-hint', 'Alt+B toggle · Shift/Alt+click on the world for block highlights');
    lines.style.whiteSpace = 'pre-wrap';
    proof.body.appendChild(lines);
    var btns = h('div', 'nt-btns');
    btns.appendChild(button('Copy status', '', function (ev) {
      var text = JSON.stringify({ config: Neo.config, status: Neo.status.modules }, null, 2);
      copyText(ev.currentTarget, text, 'Copy status');
    }, 'Copy the whole config and status as JSON to the clipboard.'));
    btns.appendChild(button('Reset settings', 'danger', function () {
      if (!root.confirm('Reset all NeoPack settings? Saved world-finder results will be kept.')) return;
      var keepMaster = Neo.config.master;
      Neo.save(Neo.clone(Neo.DEFAULTS));
      Neo.save({ master: keepMaster });
      refresh(true);
    }, 'Every setting goes back to its default.'));
    proof.body.appendChild(btns);
    body.appendChild(proof);

    var movement = card('Movement lab', 'boot', 'cyan',
      'Passive black-box recording: positions, HP, death/respawn and server corrections. No physics or packets are modified.', true);
    var movementNote = h('div', 'nt-note');
    movement.body.appendChild(movementNote);
    var movementButtons = h('div', 'nt-btns');
    movementButtons.appendChild(button('Record 2 min', '', function () {
      if (Neo.movement) Neo.movement.start();
      refresh();
    }));
    movementButtons.appendChild(button('Stop', '', function () {
      if (Neo.movement) Neo.movement.stop();
      refresh();
    }));
    movementButtons.appendChild(button('Copy trace', '', function (ev) {
      if (Neo.movement) copyText(ev.currentTarget, JSON.stringify(Neo.movement.report(), null, 2), 'Copy trace');
    }));
    movement.body.appendChild(movementButtons);
    body.appendChild(movement);
    refreshers.push(function () {
      var m = Neo.movement && Neo.movement.status();
      movementNote.textContent = m
        ? m.profile + ' · ' + (m.recording ? 'recording' : 'idle') + ' · ' +
          m.samples + ' samples · ' + m.corrections + ' corrections · ' + (m.events || 0) + ' events'
        : 'movement diagnostics unavailable';
    });

    var about = card('Modules', 'world', null, 'What each part does.', true);
    [
      ['Dashboard', 'character, health, coordinates, gems and every module switch'],
      ['Visuals', 'ESP boxes and tracers per category, block filters, hitboxes, names, ids, fullbright, scanner'],
      ['Farm', 'auto fishing, automatic platform recycling and the world cleaner'],
      ['Misc', 'parkour, world finder, Neo Bird, unlimited zoom, background activity'],
      ['Farm depot', 'automatically finds a clear BARN_BLOCK; no painting or imported plan required'],
      ['World cleaner', 'top-down sweep, hazards only from within reach, preserve/keep regex']
    ].forEach(function (pair) {
      var row = h('div', 'nt-kv');
      row.appendChild(h('span', '', pair[0]));
      var v = h('b', '', '');
      v.style.cssText = 'font-weight:500;color:#8fa3bd;font-size:10.5px;text-align:right;max-width:260px;white-space:normal';
      v.textContent = pair[1];
      row.appendChild(v);
      about.body.appendChild(row);
    });
    body.appendChild(about);

    refreshers.push(function () {
      var vs = Neo.status.modules.visual || {};
      var fs = Neo.status.modules.fishing || {};
      lines.textContent = 'version ' + Neo.version +
        '\nsocket ' + (Neo.net.stats.hooked ? 'hooked' : 'not hooked') +
        '\nworld ' + ((Neo.game.world && Neo.game.world.name) || '–') +
        '\ncamera ' + (vs.exact ? 'exact' : 'fallback') +
        (Neo.zoom.factor() > 1 ? '\nzoom ' + Neo.zoom.factor() + '×' : '') +
        '\nfocus ' + (Neo.focus && Neo.focus.active() ? 'faked' : 'normal') +
        '\nfishing ' + (fs.phase || 'off') + (fs.error ? ' — ' + fs.error : '');
    });
  }

  var SECTION_BUILDERS = {
    dashboard: sectionDashboard,
    visuals: sectionVisuals,
    farm: sectionFarm,
    misc: sectionMisc,
    settings: sectionSettings
  };

  // ---------------------------------------------------------------- render

  function copyText(btn, text, original) {
    Promise.resolve().then(function () {
      if (!navigator.clipboard) throw new Error('clipboard unavailable');
      return navigator.clipboard.writeText(text);
    }).then(function () {
      btn.textContent = 'Copied';
    }, function () {
      btn.textContent = 'Copy failed';
    }).then(function () {
      setTimeout(function () { btn.textContent = original; }, 1600);
    });
  }

  /** Open a page by id; old ids (overview, visual, movement…) are mapped. */
  function selectSection(id) {
    var target = ALIAS[id] || id;
    if (!SECTION_BUILDERS[target]) return;
    var previous = active;
    active = target;
    if (!ui) return;
    pageScroll[previous] = ui.body.scrollTop;
    hideTip();
    var pages = ui.pages;
    Object.keys(pages).forEach(function (key) {
      pages[key].classList.toggle('on', key === target);
    });
    Object.keys(ui.nav).forEach(function (key) {
      ui.nav[key].classList.toggle('on', key === target);
      ui.nav[key].setAttribute('aria-current', key === target ? 'page' : 'false');
    });
    if (ui.search) {
      ui.search.value = '';
      filterCards('');
    }
    ui.body.scrollTop = pageScroll[target] || 0;
    refresh();
  }

  function refresh(reset) {
    if (!ui) return;
    for (var i = 0; i < refreshers.length; i += 1) {
      try {
        refreshers[i](reset);
      } catch (e) {
        /* a section refresh must never break the panel */
      }
    }
    // Every reusable control syncs, not just the dashboard's switches.
    ui.host.querySelectorAll('.nt-row, .nt-mini').forEach(function (el) {
      if (el.sync) el.sync();
    });
    if (ui.search && ui.search.value) filterCards(ui.search.value);
    syncRail();
  }

  /** Hide the cards that do not mention the query, on the open page only. */
  function filterCards(text) {
    if (!ui) return;
    var q = String(text || '').trim().toLowerCase();
    var page = ui.pages[active];
    if (!page) return;
    var cards = page.querySelectorAll('.nt-card, .nt-hero');
    var matches = 0;
    for (var i = 0; i < cards.length; i += 1) {
      var hay = (cards[i].textContent || '') + ' ' +
        Array.prototype.map.call(cards[i].querySelectorAll('[data-tip]'), function (el) {
          return el.getAttribute('data-tip');
        }).join(' ');
      var visible = !q || hay.toLowerCase().indexOf(q) !== -1;
      cards[i].style.display = visible ? '' : 'none';
      if (visible) matches += 1;
    }
    ui.empty.hidden = matches > 0;
  }

  function sectionLive(id) {
    var st = Neo.status.modules || {};
    if (id === 'dashboard') return runnerCount() > 0;
    if (id === 'visuals') return !!(Neo.config.visual.on && Neo.config.master);
    if (id === 'farm') {
      if (!Neo.config.master) return false;
      return !!(Neo.config.fishing.on || Neo.config.farm.on || Neo.config.cleaner.on);
    }
    if (id === 'misc') {
      if (!Neo.config.master) return false;
      return !!((st.finder && st.finder.running) || (st.bird && st.bird.running) ||
        (st.parkour && st.parkour.on) || (Neo.focus && Neo.focus.active()));
    }
    return false;
  }

  function syncRail() {
    if (!ui) return;
    if (ui.master) {
      ui.master.textContent = Neo.config.master ? '● ACTIVE' : '○ PAUSED';
      ui.master.classList.toggle('off', !Neo.config.master);
    }
    if (ui.version) ui.version.textContent = 'v' + Neo.version;
    SECTIONS.forEach(function (s) {
      var btn = ui.nav[s.id];
      if (btn) btn.classList.toggle('live', sectionLive(s.id));
    });
    if (ui.title) {
      ui.title.textContent = Neo.config.master ? 'NeoPack' : 'NeoPack · paused';
    }
    if (ui.subtitle) {
      var world = (Neo.game.world && Neo.game.world.name) || (Neo.status.modules.scanner && Neo.status.modules.scanner.world) || '';
      ui.subtitle.textContent = world ? 'in ' + world : 'not in a world';
    }
  }

  function build() {
    if (ui) return ui;
    var host = h('div', '');
    host.id = 'neo-toolkit';
    var style = document.createElement('style');
    style.textContent = CSS;

    var shell = h('div', 'nt-shell');
    shell.setAttribute('role', 'region');
    shell.setAttribute('aria-label', 'NeoPack');
    var side = h('div', 'nt-side');
    var brand = h('div', 'nt-brand');
    var brandLogo = h('div', 'nt-logo');
    brandLogo.innerHTML = svg('bolt', 13);
    brand.appendChild(brandLogo);
    var brandText = h('div', '');
    brandText.appendChild(h('b', '', 'NEOPACK'));
    brandText.appendChild(h('small', '', 'neotopia'));
    brand.appendChild(brandText);
    side.appendChild(brand);

    var nav = h('div', 'nt-nav');
    var navButtons = {};
    SECTIONS.forEach(function (s, i) {
      var b = h('button', (i === 0 ? 'on' : ''));
      b.dataset.page = s.id;
      b.appendChild(iconBox(s.icon));
      b.appendChild(h('span', 'nt-lbl', s.name));
      b.appendChild(h('span', 'dot'));
      b.addEventListener('click', function () {
        selectSection(s.id);
      });
      tip(b, s.name + ' page');
      navButtons[s.id] = b;
      nav.appendChild(b);
    });
    side.appendChild(nav);

    var foot = h('div', 'nt-side-foot');
    var master = h('button', 'nt-master', '● ACTIVE');
    tip(master, 'Master switch for NeoPack.');
    master.addEventListener('click', function () {
      Neo.save({ master: !Neo.config.master });
      refresh();
    });
    foot.appendChild(master);
    var version = h('div', 'nt-version', 'v' + Neo.version);
    foot.appendChild(version);
    side.appendChild(foot);

    var main = h('div', 'nt-main');
    var head = h('div', 'nt-head');
    var logo = h('div', 'nt-logo');
    logo.innerHTML = svg('bolt', 13);
    head.appendChild(logo);
    var titleWrap = h('div', 'nt-title');
    var title = document.createTextNode('NeoPack');
    var subtitle = h('small', '', 'not in a world');
    titleWrap.appendChild(title);
    titleWrap.appendChild(subtitle);
    head.appendChild(titleWrap);

    var search = document.createElement('input');
    search.className = 'nt-search';
    search.type = 'search';
    search.placeholder = 'search this page…';
    search.setAttribute('aria-label', 'Search settings on this page');
    search.addEventListener('input', function () {
      filterCards(search.value);
    });
    head.appendChild(search);

    var close = h('button', 'nt-iconbtn');
    close.innerHTML = svg('chevron', 14);
    close.title = 'Hide (Alt+B)';
    close.setAttribute('aria-label', 'Hide menu');
    close.addEventListener('click', function () {
      collapse(true);
    });
    head.appendChild(close);

    var body = h('div', 'nt-body');
    var pages = {};
    SECTIONS.forEach(function (s) {
      var page = h('div', 'nt-page');
      page.dataset.page = s.id;
      var cards = h('div', 'nt-cards');
      page.appendChild(cards);
      if (SECTION_BUILDERS[s.id]) {
        try {
          SECTION_BUILDERS[s.id](cards);
        } catch (e) {
          cards.appendChild(h('div', 'nt-empty', 'this page failed to build: ' + (e && e.message)));
        }
      }
      pages[s.id] = page;
      body.appendChild(page);
    });
    var empty = h('div', 'nt-search-empty', 'No matching settings. Try another term or section.');
    empty.hidden = true;
    empty.setAttribute('role', 'status');
    body.appendChild(empty);

    main.appendChild(head);
    main.appendChild(body);
    shell.appendChild(side);
    shell.appendChild(main);

    var pill = h('button', 'nt-pill');
    var pillLogo = h('div', 'nt-logo');
    pillLogo.innerHTML = svg('bolt', 11);
    pill.appendChild(pillLogo);
    pill.appendChild(h('span', '', 'NeoPack'));
    pill.addEventListener('click', function () {
      collapse(false);
    });
    pill.title = 'Open NeoPack (Alt+B)';

    tipEl = h('div', 'nt-tip');

    host.appendChild(style);
    host.appendChild(shell);
    host.appendChild(pill);
    host.appendChild(tipEl);
    (document.body || document.documentElement).appendChild(host);

    // the game listens for WASD on window: typing in a field here must not walk the
    // player, so keys are stopped at the panel's edge
    host.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        if (search.value) {
          search.value = '';
          filterCards('');
        } else {
          collapse(true);
        }
        if (Neo.config.move.parkourPicking && Neo.parkour) Neo.parkour.pick(false);
      }
      // Bubble, not capture: input/target handlers must still receive their keys.
      // Allow Alt+B to reach the global shortcut.
      if (!(ev.altKey && (ev.code === 'KeyB' || String(ev.key).toLowerCase() === 'b'))) {
        ev.stopPropagation();
      }
    });

    // one delegated hover description for every control in the panel
    host.addEventListener('mouseover', function (ev) {
      var target = ev.target && ev.target.closest ? ev.target.closest('[data-tip]') : null;
      if (target) showTip(target, ev.clientX, ev.clientY);
      else hideTip();
    });
    host.addEventListener('mousemove', function (ev) {
      var target = ev.target && ev.target.closest ? ev.target.closest('[data-tip]') : null;
      if (target) showTip(target, ev.clientX, ev.clientY);
    });
    host.addEventListener('mouseleave', hideTip);
    host.addEventListener('scroll', hideTip, true);

    ui = {
      host: host, shell: shell, body: body, pages: pages, nav: navButtons,
      search: search, master: master, title: title, subtitle: subtitle,
      pill: pill, version: version, empty: empty
    };
    selectSection(active);
    return ui;
  }

  function collapse(closed) {
    var host = ui && ui.host;
    if (!host) return;
    host.classList.toggle('closed', !!closed);
    if (closed && host.contains(document.activeElement)) document.activeElement.blur();
    hideTip();
    try {
      sessionStorage.setItem('neo.hub.closed', closed ? '1' : '0');
    } catch (e) {
      /* ignore */
    }
    if (!closed) refresh();
  }

  function toggle() {
    if (!ui) build();
    var closed = ui.host.classList.contains('closed');
    collapse(!closed);
  }

  document.addEventListener('neo-hub-toggle', toggle);
  document.addEventListener('neo-hub-open', function () {
    if (!ui) build();
    collapse(false);
  });

  // rebuild once the page has a body (document_start has none yet)
  function boot() {
    if (!document.body) {
      setTimeout(boot, 120);
      return;
    }
    build();
    var closed = false;
    try {
      closed = sessionStorage.getItem('neo.hub.closed') === '1';
    } catch (e) {
      closed = false;
    }
    collapse(closed);
    setInterval(function () {
      if (ui && !ui.host.classList.contains('closed')) refresh();
      else syncRail();
    }, 700);
  }

  boot();

  Neo.hub = {
    build: build,
    toggle: toggle,
    open: function () {
      if (!ui) build();
      collapse(false);
    },
    close: function () {
      collapse(true);
    },
    section: selectSection,
    refresh: refresh
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
