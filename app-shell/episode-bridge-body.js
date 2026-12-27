/* Injected by build_app.py: canonical Shell <-> Episode postMessage & pause bridge */
(function () {
  'use strict';

  var inShell = document.documentElement.classList.contains('in-shell');
  var api = window.__EPISODE_API__;
  if (!api) {
    if (inShell) document.documentElement.classList.remove('in-shell');
    return;
  }

  var targetOrigin =
    window.location.origin && window.location.origin !== 'null'
      ? window.location.origin
      : '*';

  var shellPaused = false;
  var hiddenPaused = Boolean(document.hidden);
  var lastEffectivePaused = null;
  var initialized = false;
  var startedOnce = false;
  var pendingStart = false;
  var failsafeTimer = null;

  function postToShell(payload) {
    if (!inShell || window.self === window.top) return;
    try {
      window.parent.postMessage(payload, targetOrigin);
    } catch (e) {}
  }

  function syncEffectivePause() {
    var effectivePaused = shellPaused || hiddenPaused;
    if (effectivePaused === lastEffectivePaused) return;
    lastEffectivePaused = effectivePaused;

    if (!effectivePaused && pendingStart && !startedOnce) {
      pendingStart = false;
      startedOnce = true;
      api.pause(false);
      api.start();
      return;
    }
    api.pause(effectivePaused);
  }

  // Always pause on document visibility hidden (protects standalone AND shell mode)
  document.addEventListener('visibilitychange', function () {
    hiddenPaused = Boolean(document.hidden);
    if (!inShell && !(api.isStarted && api.isStarted())) return;
    syncEffectivePause();
  });

  if (!inShell) {
    return;
  }

  // Subscribe to episode semantic events
  if (typeof api.onComplete === 'function') {
    api.onComplete(function () {
      postToShell({ type: 'EPISODE_COMPLETED' });
    });
  }

  if (typeof api.onSettingsChange === 'function') {
    api.onSettingsChange(function (settings) {
      postToShell({ type: 'EPISODE_SETTINGS_CHANGED', settings: settings });
    });
  }

  window.addEventListener('message', function (e) {
    if (e.source !== window.parent) return;
    if (
      targetOrigin !== '*' &&
      e.origin &&
      e.origin !== 'null' &&
      e.origin !== targetOrigin
    ) {
      return;
    }
    var msg = e.data;
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'SHELL_INIT') {
      if (failsafeTimer !== null) {
        window.clearTimeout(failsafeTimer);
        failsafeTimer = null;
      }
      if (msg.settings && typeof api.applySettings === 'function') {
        api.applySettings(msg.settings, { fromShell: true });
      }
      shellPaused = Boolean(msg.paused);
      hiddenPaused = Boolean(document.hidden);

      if (!initialized) {
        initialized = true;
        var shouldWait = shellPaused || hiddenPaused;
        if (msg.autoStart) {
          if (shouldWait) {
            pendingStart = true;
            lastEffectivePaused = true;
            api.pause(true);
          } else {
            startedOnce = true;
            lastEffectivePaused = false;
            api.pause(false);
            api.start();
          }
        } else {
          syncEffectivePause();
        }
      } else {
        syncEffectivePause();
      }
      return;
    }

    if (msg.type === 'SHELL_SETTINGS_SYNC') {
      if (msg.settings && typeof api.applySettings === 'function') {
        api.applySettings(msg.settings, { fromShell: true });
      }
      return;
    }

    if (msg.type === 'SHELL_PAUSE') {
      shellPaused = Boolean(msg.paused);
      syncEffectivePause();
    }
  });

  // Failsafe: if opened outside Shell with #shell=1 and SHELL_INIT never arrives, reveal splash
  failsafeTimer = window.setTimeout(function () {
    failsafeTimer = null;
    if (!initialized) {
      document.documentElement.classList.remove('in-shell');
    }
  }, 2500);

  postToShell({ type: 'EPISODE_READY' });
})();
