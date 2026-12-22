'use strict';

var PATTERN = /^https:\/\/([a-z0-9-]+\.)*playneotopia\.com\//i;

var tabId = null;
var config = null;
var status = null;
var db = null;
var skipUntil = 0;
var connected = false;
var pollPending = false;

function $(id) {
  return document.getElementById(id);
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

function send(msg, cb) {
  if (tabId === null) {
    if (cb) cb(null);
    return;
  }
  chrome.tabs.sendMessage(tabId, msg, function (res) {
    if (chrome.runtime.lastError) {
      if (cb) cb(null);
      return;
    }
    if (cb) cb(res || null);
  });
}

function setText(name, text) {
  var el = document.querySelector('[data-live="' + name + '"]');
  if (el) el.textContent = text;
}

function moduleSwitch(key) {
  return document.querySelector('input[data-toggle="' + key + '"]');
}

function render() {
  var head = $('status');
  $('open').disabled = !connected;
  $('reload').disabled = tabId === null;
  $('master').disabled = !connected;
  document.querySelectorAll('input[data-toggle]').forEach(function (input) {
    input.disabled = !connected || !!(config && config.master === false);
    var label = input.closest('.mod').querySelector('b');
    input.setAttribute('aria-label', label.textContent);
  });
  if (tabId === null) {
    head.textContent = 'open playneotopia.com';
    $('foot').textContent = 'NeoPack only runs on the game page';
    return;
  }
  if (!connected) {
    head.textContent = 'reload the game tab';
    $('foot').textContent = 'No connection to NeoPack. Reload the game page after updating the extension.';
    return;
  }
  var st = status || {};
  var modules = st.modules || {};
  var scanner = modules.scanner || {};
  head.textContent = (scanner.world || (st.config && st.config.world) || 'not in a world') +
    ' · ' + (scanner.hooked ? 'socket ok' : 'socket silent') +
    ' · ' + (scanner.messages || 0) + ' msgs';

  var fishing = modules.fishing || {};
  setText('fishing', fishing.phase && fishing.phase !== 'off'
    ? fishing.phase + (fishing.error ? ' — ' + fishing.error : '')
    : 'off');

  var bird = modules.bird || {};
  setText('bird', bird.running
    ? (bird.phase || 'running') + ' · best ' + (((bird.stats || {}).best) || 0)
    : (bird.phase || 'off'));

  var visual = modules.visual || {};
  setText('visual', visual.on ? (st.config && st.config.visual && st.config.visual.pickMode ? 'pick mode on' : 'overlay on') : 'off');

  var butterflies = (scanner.butterflies && scanner.butterflies.total) || 0;
  setText('scanner', butterflies + ' butterflies · ' + ((scanner.drops && scanner.drops.count) || 0) + ' drops');

  var finder = modules.finder || {};
  setText('finder', finder.running
    ? 'scanning ' + (finder.cand || '…') + ' · ' + ((finder.counters && finder.counters.free) || 0) + ' free'
    : (finder.note || finder.phase || 'idle'));

  var farm = modules.farm || {};
  setText('farm', farm.on
    ? (farm.phase || 'running') + ' · ' + (farm.planted || 0) + ' planted' + (farm.error ? ' — ' + farm.error : '')
    : 'off');

  var cleaner = modules.cleaner || {};
  setText('cleaner', cleaner.on
    ? (cleaner.phase || 'sweeping') + ' · ' + ((cleaner.stats && cleaner.stats.broken) || 0) + ' broken' +
      (cleaner.error ? ' — ' + cleaner.error : '')
    : 'off');

  var stats = (fishing.stats || {});
  $('stCatch').textContent = String(stats.catches || 0);
  $('stBest').textContent = String(((bird.stats || {}).best) || 0);
  $('stButter').textContent = String(butterflies);
  $('stFree').textContent = String(((finder.counters || {}).free) || (db && db.found ? db.found.length : 0));

  if (Date.now() > skipUntil) {
    if (config) {
      $('master').checked = config.master !== false;
      ['fishing.on', 'bird.on', 'visual.on', 'scanner.on', 'finder.on', 'farm.on', 'cleaner.on'].forEach(function (key) {
        var input = moduleSwitch(key);
        if (!input) return;
        var parts = key.split('.');
        input.checked = !!(config[parts[0]] && config[parts[0]][parts[1]]);
        input.disabled = config.master === false;
      });
    }
  }
  $('foot').textContent = 'Alt+B opens the in-page menu · settings and filters live there';
}

function poll() {
  if (tabId === null || pollPending) return;
  pollPending = true;
  send({ cmd: 'status' }, function (res) {
    pollPending = false;
    connected = !!(res && res.status && res.status.config);
    if (!res) {
      status = null;
      config = null;
      render();
      return;
    }
    status = res.status || null;
    config = (res.status && res.status.config) || res.config || config;
    db = res.db || null;
    render();
  });
}

document.querySelectorAll('input[data-toggle]').forEach(function (input) {
  input.addEventListener('change', function () {
    var patch = patchOf(input.dataset.toggle, input.checked);
    if (input.checked && config && config.master === false) patch.master = true;
    skipUntil = Date.now() + 900;
    send({ cmd: 'patch', patch: patch }, function () {
      setTimeout(poll, 80);
    });
  });
});

$('master').addEventListener('change', function () {
  skipUntil = Date.now() + 900;
  send({ cmd: 'patch', patch: { master: $('master').checked } }, function () {
    setTimeout(poll, 80);
  });
});

$('open').addEventListener('click', function () {
  send({ cmd: 'hub' }, function (res) {
    if (res && res.ok) window.close();
    else {
      connected = false;
      render();
    }
  });
});

$('reload').addEventListener('click', function () {
  if (tabId !== null) chrome.tabs.reload(tabId);
});

chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
  var tab = tabs && tabs[0];
  if (!tab || !PATTERN.test(tab.url || '')) {
    tabId = null;
    render();
    return;
  }
  tabId = tab.id;
  poll();
  setInterval(poll, 700);
});
