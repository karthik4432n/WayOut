(function () {
  'use strict';

  const Engine = window.WayOutEngine;
  if (!Engine) {
    throw new Error('WayOutEngine failed to load.');
  }

  // Max cm offered on the repair slider
  const MAX_REPAIR_CM = 40;

  // Application state
  const state = {
    machineLength: Engine.DEFAULT_CONFIG.machineLength,
    machineWidth: Engine.DEFAULT_CONFIG.machineWidth,
    activeRevId: 'original',
    repairArm: 'b',
    repairCm: 0,
    result: null,
    revCache: {},
    thresholdCache: {},
    // Replay state
    playing: false,
    progress: 0, // 0..1 along arc-length parameterized path
    speed: 1,
    pathMetrics: null,
    rafId: null,
    lastFrameMs: 0,
    // Async debounce token so slider spam never leaves stale results
    checkToken: 0,
    debounceTimer: null,
    thresholdScanToken: 0,
    thresholdScanTimer: null,
  };

  // DOM references
  const dom = {
    canvas: document.getElementById('scene-canvas'),
    canvasWrap: document.getElementById('canvas-wrap'),
    computingPill: document.getElementById('computing-pill'),
    stageStatus: document.getElementById('stage-status'),
    chipDims: document.getElementById('chip-dims'),

    btnPlay: document.getElementById('btn-play'),
    playIcon: document.getElementById('play-icon'),
    playLabel: document.getElementById('play-label'),
    btnRestart: document.getElementById('btn-restart'),
    scrubber: document.getElementById('replay-scrubber'),
    speedBtns: Array.from(document.querySelectorAll('.btn-speed')),
    liveClearance: document.getElementById('live-clearance'),

    revBtns: Array.from(document.querySelectorAll('.rev-btn')),
    verdictBanner: document.getElementById('verdict-banner'),
    verdictIcon: document.getElementById('verdict-icon'),
    verdictKicker: document.getElementById('verdict-kicker'),
    verdictTitle: document.getElementById('verdict-title'),
    verdictReason: document.getElementById('verdict-reason'),
    metricALabel: document.getElementById('metric-a-label'),
    metricAVal: document.getElementById('metric-a-val'),
    metricBLabel: document.getElementById('metric-b-label'),
    metricBVal: document.getElementById('metric-b-val'),
    verdictFootnote: document.getElementById('verdict-footnote'),

    armBtns: Array.from(document.querySelectorAll('.arm-btn')),
    repairCmValue: document.getElementById('repair-cm-value'),
    repairWidthSub: document.getElementById('repair-width-sub'),
    repairSlider: document.getElementById('repair-slider'),
    btnStepMinus: document.getElementById('btn-step-minus'),
    btnStepPlus: document.getElementById('btn-step-plus'),
    btnJumpPass: document.getElementById('btn-jump-pass'),
    zoneFail: document.getElementById('zone-fail'),
    zoneGap: document.getElementById('zone-gap'),
    zonePass: document.getElementById('zone-pass'),
    zoneMarker: document.getElementById('zone-marker'),
    repairNote: document.getElementById('repair-note'),

    inputLength: document.getElementById('input-length'),
    inputWidth: document.getElementById('input-width'),
    btnApplyCustom: document.getElementById('btn-apply-custom'),
    btnResetDefault: document.getElementById('btn-reset-default'),
    customFeedback: document.getElementById('custom-feedback'),
  };

  const ctx = dom.canvas.getContext('2d');

  // Precomputed hatched pattern for solid concrete inner block
  let hatchPattern = null;
  function getHatchPattern() {
    if (hatchPattern) return hatchPattern;
    const tile = document.createElement('canvas');
    tile.width = 14;
    tile.height = 14;
    const tctx = tile.getContext('2d');
    tctx.fillStyle = '#1e222a';
    tctx.fillRect(0, 0, 14, 14);
    tctx.strokeStyle = 'rgba(255, 255, 255, 0.055)';
    tctx.lineWidth = 1.5;
    tctx.beginPath();
    tctx.moveTo(-2, 14);
    tctx.lineTo(14, -2);
    tctx.moveTo(0, 16);
    tctx.lineTo(16, 0);
    tctx.stroke();
    hatchPattern = ctx.createPattern(tile, 'repeat');
    return hatchPattern;
  }

  function formatCm(meters) {
    const cm = meters * 100;
    if (meters > 0 && cm < 0.1) return '< 0.1 cm';
    if (Math.abs(cm) < 0.05) return '0.0 cm';
    return (cm >= 0 ? '' : '−') + Math.abs(cm).toFixed(1) + ' cm';
  }

  function formatSignedCm(meters) {
    const cm = meters * 100;
    if (Math.abs(cm) < 0.05) return '0.0 cm';
    return (cm > 0 ? '+' : '−') + Math.abs(cm).toFixed(1) + ' cm';
  }

  function currentBaseArms() {
    const rev = Engine.REVISIONS[state.activeRevId] || Engine.REVISIONS.original;
    return { baseA: rev.armA, baseB: rev.armB, rev };
  }

  function currentEffectiveConfig() {
    const { baseA, baseB } = currentBaseArms();
    const extra = state.repairCm / 100;
    return {
      armA: state.repairArm === 'a' ? baseA + extra : baseA,
      armB: state.repairArm === 'b' ? baseB + extra : baseB,
      machineLength: state.machineLength,
      machineWidth: state.machineWidth,
    };
  }

  // Arc-length parameterization so replay moves at smooth, constant visual pace
  function buildPathMetrics(path) {
    if (!path || path.length < 2) return null;
    const cum = [0];
    let total = 0;
    for (let i = 1; i < path.length; i++) {
      const ds = Math.hypot(path[i].x - path[i - 1].x, path[i].y - path[i - 1].y);
      const dAng = Math.abs(path[i].theta - path[i - 1].theta) * 0.55;
      total += Math.max(0.0001, ds + dAng);
      cum.push(total);
    }
    return { path, cum, total };
  }

  function samplePath(metrics, u) {
    if (!metrics) return null;
    const clamped = Math.max(0, Math.min(1, u));
    const target = clamped * metrics.total;
    const cum = metrics.cum;
    const p = metrics.path;
    let lo = 0;
    let hi = cum.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (cum[mid] <= target) lo = mid;
      else hi = mid;
    }
    const segLen = cum[hi] - cum[lo];
    const t = segLen > 1e-9 ? (target - cum[lo]) / segLen : 0;
    return {
      x: p[lo].x + (p[hi].x - p[lo].x) * t,
      y: p[lo].y + (p[hi].y - p[lo].y) * t,
      theta: p[lo].theta + (p[hi].theta - p[lo].theta) * t,
    };
  }

  function cacheKeyForConfig(cfg) {
    return [cfg.armA.toFixed(3), cfg.armB.toFixed(3), cfg.machineLength.toFixed(3), cfg.machineWidth.toFixed(3)].join('|');
  }

  function getCachedOrSolve(cfg) {
    const key = cacheKeyForConfig(cfg);
    if (!state.revCache[key]) {
      state.revCache[key] = Engine.solveExit(cfg);
    }
    return state.revCache[key];
  }

  function getAnalyticalFlipCm(baseA, baseB, armKey) {
    for (let cm = 0; cm <= MAX_REPAIR_CM; cm++) {
      const a = armKey === 'a' ? baseA + cm / 100 : baseA;
      const b = armKey === 'b' ? baseB + cm / 100 : baseB;
      const info = Engine.analyzeLCorridor(a, b, state.machineLength, state.machineWidth);
      if (!info.provenImpossible && info.minAnalyticalClearance >= 0) return cm;
    }
    return null;
  }

  function getThresholdKey(baseA, baseB, armKey) {
    return [baseA.toFixed(3), baseB.toFixed(3), state.machineLength.toFixed(3), state.machineWidth.toFixed(3), armKey].join('|');
  }

  function getOrStartThresholdScan(baseA, baseB, armKey) {
    const key = getThresholdKey(baseA, baseB, armKey);
    const existing = state.thresholdCache[key];
    if (existing && !existing.scanning) return existing;

    const analyticalThresholdCm = getAnalyticalFlipCm(baseA, baseB, armKey);
    if (!existing) {
      state.thresholdCache[key] = {
        targetArm: armKey,
        analyticalThresholdCm,
        solverThresholdCm: null,
        scanning: analyticalThresholdCm !== null,
      };
    }

    const entry = state.thresholdCache[key];
    if (!entry.scanning) return entry;

    // Non-blocking async scan so clicking A+B or changing arm never freezes the browser
    const scanToken = ++state.thresholdScanToken;
    clearTimeout(state.thresholdScanTimer);

    const startCm = Math.max(0, analyticalThresholdCm);
    let cm = startCm;

    function stepScan() {
      if (scanToken !== state.thresholdScanToken) return;
      if (cm > MAX_REPAIR_CM) {
        entry.scanning = false;
        renderRepairPanelOnly();
        return;
      }
      const cfg = {
        armA: armKey === 'a' ? baseA + cm / 100 : baseA,
        armB: armKey === 'b' ? baseB + cm / 100 : baseB,
        machineLength: state.machineLength,
        machineWidth: state.machineWidth,
      };
      const res = getCachedOrSolve(cfg);
      if (res.canExit) {
        entry.solverThresholdCm = cm;
        entry.scanning = false;
        renderRepairPanelOnly();
        return;
      }
      cm++;
      state.thresholdScanTimer = setTimeout(stepScan, 18);
    }

    state.thresholdScanTimer = setTimeout(stepScan, 40);
    return entry;
  }

  function refreshRevisionDots() {
    const revs = Engine.getStandardRevisions(state.machineLength, state.machineWidth);
    for (const r of revs) {
      const res = getCachedOrSolve(r);
      const dot = document.querySelector('[data-dot="' + r.id + '"]');
      const meta = document.querySelector('[data-meta="' + r.id + '"]');
      if (dot) {
        dot.classList.remove('is-pass', 'is-fail', 'is-warn');
        if (res.canExit) dot.classList.add('is-pass');
        else if (res.verdict === 'impossible') dot.classList.add('is-fail');
        else dot.classList.add('is-warn');
      }
      if (meta) {
        meta.textContent = r.armA.toFixed(2) + ' m / ' + r.armB.toFixed(2) + ' m';
      }
    }
  }

  function stopPlayback() {
    state.playing = false;
    if (state.rafId !== null) {
      cancelAnimationFrame(state.rafId);
      state.rafId = null;
    }
    updatePlayButtonUI();
  }

  function updatePlayButtonUI() {
    const canPlay = Boolean(state.result && state.result.canExit && state.pathMetrics);
    dom.btnPlay.disabled = !canPlay;
    dom.btnRestart.disabled = !canPlay;
    dom.scrubber.disabled = !canPlay;
    if (state.playing) {
      dom.playIcon.textContent = '⏸';
      dom.playLabel.textContent = 'Pause';
    } else if (canPlay && state.progress >= 0.999) {
      dom.playIcon.textContent = '↻';
      dom.playLabel.textContent = 'Replay';
    } else {
      dom.playIcon.textContent = '▶';
      dom.playLabel.textContent = 'Play';
    }
  }

  function startPlayback() {
    if (!state.result || !state.result.canExit || !state.pathMetrics) return;
    if (state.progress >= 0.999) {
      state.progress = 0;
    }
    state.playing = true;
    state.lastFrameMs = performance.now();
    updatePlayButtonUI();
    if (state.rafId !== null) cancelAnimationFrame(state.rafId);
    state.rafId = requestAnimationFrame(tickPlayback);
  }

  function tickPlayback(now) {
    if (!state.playing) return;
    const dt = Math.min(0.05, Math.max(0, (now - state.lastFrameMs) / 1000));
    state.lastFrameMs = now;
    // Complete full exit in ~4.2 s at 1x speed
    const baseDurationSec = 4.2;
    state.progress = Math.min(1, state.progress + (dt * state.speed) / baseDurationSec);
    dom.scrubber.value = String(Math.round(state.progress * 1000));
    render();
    if (state.progress >= 1) {
      stopPlayback();
      return;
    }
    state.rafId = requestAnimationFrame(tickPlayback);
  }

  function runActiveCheck(options) {
    const opts = options || {};
    const autoPlay = Boolean(opts.autoPlay);
    const token = ++state.checkToken;

    stopPlayback();

    const cfg = currentEffectiveConfig();
    const key = cacheKeyForConfig(cfg);
    const isCached = Boolean(state.revCache[key]);

    if (!isCached) {
      dom.computingPill.hidden = false;
    }

    // Yield one short frame when uncached so the computing indicator paints cleanly
    const execute = () => {
      if (token !== state.checkToken) return;
      const res = getCachedOrSolve(cfg);
      if (token !== state.checkToken) return;

      dom.computingPill.hidden = true;
      state.result = res;
      state.pathMetrics = res.canExit ? buildPathMetrics(res.path) : null;
      state.progress = res.canExit ? 0 : 1;
      dom.scrubber.value = res.canExit ? '0' : '1000';

      updateVerdictUI(res);
      updateRepairUI();
      updatePlayButtonUI();
      render();

      if (autoPlay && res.canExit) {
        startPlayback();
      }
    };

    if (isCached || opts.sync) {
      execute();
    } else {
      setTimeout(execute, 16);
    }
  }

  function updateVerdictUI(res) {
    const b = dom.verdictBanner;
    b.classList.remove('is-pass', 'is-fail', 'is-warn');

    const { analysis, resolution } = res;
    if (res.canExit) {
      b.classList.add('is-pass');
      dom.verdictIcon.textContent = '✓';
      dom.verdictKicker.textContent = 'Verified route found';
      dom.verdictTitle.textContent = 'Can exit';
      dom.verdictReason.textContent = 'A continuous, collision-free path clears the L-corner all the way out the doorway.';
      dom.metricALabel.textContent = 'Min path gap';
      dom.metricAVal.textContent = formatCm(res.minClearance);
      dom.metricBLabel.textContent = 'Theoretical corner gap';
      dom.metricBVal.textContent = formatSignedCm(analysis.minAnalyticalClearance);
      dom.verdictFootnote.textContent =
        'Checked ' + res.expansions.toLocaleString() + ' poses · grid ' +
        (resolution ? (resolution.dxy * 100).toFixed(1) + ' cm / ' + resolution.dThetaDeg.toFixed(1) + '°' : 'exact');
    } else if (res.verdict === 'impossible') {
      b.classList.add('is-fail');
      dom.verdictIcon.textContent = '✕';
      dom.verdictKicker.textContent = 'Mathematically proven';
      dom.verdictTitle.textContent = res.headline;
      dom.verdictReason.textContent = res.reason;
      dom.metricALabel.textContent = 'Corner shortfall';
      dom.metricAVal.textContent = formatSignedCm(analysis.minAnalyticalClearance);
      dom.metricBLabel.textContent = 'Critical angle';
      dom.metricBVal.textContent = analysis.criticalThetaDeg.toFixed(1) + '°';
      dom.verdictFootnote.textContent =
        res.expansions > 0
          ? 'Also ran real search (' + res.expansions.toLocaleString() + ' poses) to show where it jams.'
          : 'Blocked at starting bay before turning.';
    } else {
      b.classList.add('is-warn');
      dom.verdictIcon.textContent = '?';
      dom.verdictKicker.textContent = 'Honest search limit';
      dom.verdictTitle.textContent = 'No route found at this resolution';
      dom.verdictReason.textContent = 'The corner might be passable, but this gap is too tight for the discrete search grid.';
      dom.metricALabel.textContent = 'Theoretical gap';
      dom.metricAVal.textContent = formatSignedCm(analysis.minAnalyticalClearance);
      dom.metricBLabel.textContent = 'Critical angle';
      dom.metricBVal.textContent = analysis.criticalThetaDeg.toFixed(1) + '°';
      dom.verdictFootnote.textContent =
        'Checked ' + res.expansions.toLocaleString() + ' poses · grid ' +
        (resolution ? (resolution.dxy * 100).toFixed(1) + ' cm / ' + resolution.dThetaDeg.toFixed(1) + '°' : 'n/a');
    }

    dom.stageStatus.textContent =
      'Arm A ' + res.room.armA.toFixed(2) + ' m · Arm B ' + res.room.armB.toFixed(2) + ' m';
  }

  function renderRepairPanelOnly() {
    const { baseA, baseB } = currentBaseArms();
    const cfg = currentEffectiveConfig();
    const activeArmName = state.repairArm === 'a' ? 'Arm A' : 'Arm B';
    const activeArmWidth = state.repairArm === 'a' ? cfg.armA : cfg.armB;

    dom.repairCmValue.textContent = '+' + state.repairCm + ' cm';
    dom.repairWidthSub.textContent = activeArmName + ' = ' + activeArmWidth.toFixed(2) + ' m';
    dom.repairSlider.value = String(state.repairCm);
    dom.btnStepMinus.disabled = state.repairCm <= 0;
    dom.btnStepPlus.disabled = state.repairCm >= MAX_REPAIR_CM;

    for (const btn of dom.armBtns) {
      const isActive = btn.dataset.arm === state.repairArm;
      btn.classList.toggle('is-active', isActive);
      btn.setAttribute('aria-pressed', String(isActive));
    }

    const key = getThresholdKey(baseA, baseB, state.repairArm);
    const info = state.thresholdCache[key] || {
      analyticalThresholdCm: getAnalyticalFlipCm(baseA, baseB, state.repairArm),
      solverThresholdCm: null,
      scanning: false,
    };
    const aFlip = info.analyticalThresholdCm;
    const sFlip = info.solverThresholdCm;

    const failEnd = aFlip === null ? MAX_REPAIR_CM : Math.min(MAX_REPAIR_CM, aFlip);
    const hasVerifiedPass = sFlip !== null;
    const passStart = hasVerifiedPass
      ? Math.min(MAX_REPAIR_CM, sFlip)
      : MAX_REPAIR_CM;
    const gapWidth = Math.max(0, passStart - failEnd);

    dom.zoneFail.style.width = (failEnd / MAX_REPAIR_CM) * 100 + '%';
    dom.zoneGap.style.width = (gapWidth / MAX_REPAIR_CM) * 100 + '%';
    dom.zoneGap.style.borderTopRightRadius = hasVerifiedPass ? '0' : '999px';
    dom.zoneGap.style.borderBottomRightRadius = hasVerifiedPass ? '0' : '999px';
    dom.zonePass.style.display = hasVerifiedPass ? '' : 'none';
    dom.zoneMarker.style.left = (state.repairCm / MAX_REPAIR_CM) * 100 + '%';

    dom.btnJumpPass.disabled = sFlip === null || state.repairCm === sFlip;

    if (aFlip === 0 && sFlip === 0) {
      dom.repairNote.textContent =
        'Already passes with +0 cm added. You can still test wider openings with the slider.';
      dom.btnJumpPass.textContent = 'Passes at +0';
    } else if (info.scanning) {
      const failCm = Math.max(0, (aFlip || 1) - 1);
      dom.repairNote.textContent =
        'Impossible at +' + failCm + ' cm · theory opens at +' + aFlip +
        ' cm · scanning exact A* passing width…';
      dom.btnJumpPass.textContent = 'Scanning…';
    } else if (aFlip !== null && sFlip !== null) {
      const failCm = Math.max(0, aFlip - 1);
      if (sFlip > aFlip) {
        dom.repairNote.textContent =
          'Verified flip on ' + activeArmName + ': +' + failCm + ' cm impossible · +' +
          aFlip + ' cm opens theoretical gap · +' + sFlip + ' cm first route verified by A*.';
      } else {
        dom.repairNote.textContent =
          'Verified flip on ' + activeArmName + ': +' + failCm + ' cm impossible · +' +
          sFlip + ' cm passes.';
      }
      dom.btnJumpPass.textContent = 'Jump to +' + sFlip + ' cm';
    } else if (aFlip !== null) {
      dom.repairNote.textContent =
        'Theory opens at +' + aFlip + ' cm, but A* did not verify a route within +' + MAX_REPAIR_CM + ' cm.';
      dom.btnJumpPass.textContent = 'No fix ≤ ' + MAX_REPAIR_CM;
    } else {
      dom.repairNote.textContent =
        'Restoring up to +' + MAX_REPAIR_CM + ' cm on ' + activeArmName + ' is still not enough to clear this machine.';
      dom.btnJumpPass.textContent = 'Need > ' + MAX_REPAIR_CM + ' cm';
    }
  }

  function updateRepairUI() {
    const { baseA, baseB } = currentBaseArms();
    getOrStartThresholdScan(baseA, baseB, state.repairArm);
    renderRepairPanelOnly();
  }

  function setRevision(revId, autoPlay) {
    state.activeRevId = revId;
    state.repairCm = 0;
    for (const btn of dom.revBtns) {
      const active = btn.dataset.rev === revId;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
    runActiveCheck({ autoPlay: Boolean(autoPlay) });
  }

  function scheduleRepairCheck(cm) {
    const clamped = Math.max(0, Math.min(MAX_REPAIR_CM, Math.round(cm)));
    state.repairCm = clamped;
    renderRepairPanelOnly();
    clearTimeout(state.debounceTimer);
    // Keep dragging snappy; solve immediately on short debounce
    state.debounceTimer = setTimeout(() => {
      runActiveCheck({ autoPlay: false });
    }, 65);
  }

  // ------------------------------------------------------------
  // Canvas Rendering (Crisp DPR-scaled 2D architectural blueprint)
  // ------------------------------------------------------------
  function resizeCanvasIfNeeded() {
    const rect = dom.canvasWrap.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(100, Math.round(rect.width * dpr));
    const h = Math.max(100, Math.round(rect.height * dpr));
    if (dom.canvas.width !== w || dom.canvas.height !== h) {
      dom.canvas.width = w;
      dom.canvas.height = h;
    }
    return { cssW: rect.width, cssH: rect.height, dpr };
  }

  function render() {
    const res = state.result;
    if (!res) return;
    const room = res.room;
    const { cssW, cssH, dpr } = resizeCanvasIfNeeded();

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Background
    ctx.fillStyle = '#14171c';
    ctx.fillRect(0, 0, cssW, cssH);

    // Compute world-to-screen transform with generous padding for labels & exit arrow
    const worldMinX = -0.55;
    const worldMaxX = room.armLenH + Math.max(1.25, room.machineLength * 0.62);
    const worldMinY = -0.62;
    const worldMaxY = room.armLenV + 0.65;
    const worldW = worldMaxX - worldMinX;
    const worldH = worldMaxY - worldMinY;
    const padX = 28;
    const padY = 24;
    const scale = Math.min((cssW - padX * 2) / worldW, (cssH - padY * 2) / worldH);
    const drawW = worldW * scale;
    const drawH = worldH * scale;
    const originX = (cssW - drawW) * 0.5 - worldMinX * scale;
    const originY = (cssH - drawH) * 0.5 + worldMaxY * scale;

    const toSX = (wx) => originX + wx * scale;
    const toSY = (wy) => originY - wy * scale;

    // 1. Subtle architectural grid (0.5 m minor, 1.0 m major)
    ctx.save();
    ctx.lineWidth = 1;
    const gridMaxX = Math.ceil(worldMaxX + 1);
    const gridMaxY = Math.ceil(worldMaxY + 1);
    for (let gx = -1; gx <= gridMaxX; gx += 0.5) {
      const sx = toSX(gx);
      const isMajor = Math.abs(gx - Math.round(gx)) < 1e-6;
      ctx.strokeStyle = isMajor ? 'rgba(255,255,255,0.055)' : 'rgba(255,255,255,0.022)';
      ctx.beginPath();
      ctx.moveTo(sx, 0);
      ctx.lineTo(sx, cssH);
      ctx.stroke();
    }
    for (let gy = -1; gy <= gridMaxY; gy += 0.5) {
      const sy = toSY(gy);
      const isMajor = Math.abs(gy - Math.round(gy)) < 1e-6;
      ctx.strokeStyle = isMajor ? 'rgba(255,255,255,0.055)' : 'rgba(255,255,255,0.022)';
      ctx.beginPath();
      ctx.moveTo(0, sy);
      ctx.lineTo(cssW, sy);
      ctx.stroke();
    }
    ctx.restore();

    // 2. Walkable L-corridor floor
    ctx.fillStyle = '#1c2129';
    ctx.beginPath();
    ctx.moveTo(toSX(0), toSY(0));
    ctx.lineTo(toSX(room.armLenH), toSY(0));
    ctx.lineTo(toSX(room.armLenH), toSY(room.armB));
    ctx.lineTo(toSX(room.armA), toSY(room.armB));
    ctx.lineTo(toSX(room.armA), toSY(room.armLenV));
    ctx.lineTo(toSX(0), toSY(room.armLenV));
    ctx.closePath();
    ctx.fill();

    // Open exit apron outside doorway
    const apronGrad = ctx.createLinearGradient(toSX(room.armLenH), 0, toSX(room.armLenH + 1.1), 0);
    apronGrad.addColorStop(0, res.canExit ? 'rgba(34, 197, 94, 0.14)' : 'rgba(239, 68, 68, 0.08)');
    apronGrad.addColorStop(1, 'rgba(34, 197, 94, 0)');
    ctx.fillStyle = apronGrad;
    ctx.fillRect(toSX(room.armLenH), toSY(room.armB), 1.1 * scale, room.armB * scale);

    // 3. Solid inner building block (concrete hatch)
    ctx.fillStyle = getHatchPattern();
    ctx.fillRect(
      toSX(room.armA),
      toSY(room.armLenV),
      (room.armLenH - room.armA) * scale,
      (room.armLenV - room.armB) * scale
    );

    // Dashed original 1.30 m wall reference so judges instantly see what Edit A / B changed
    const origA = Engine.DEFAULT_CONFIG.originalArmA;
    const origB = Engine.DEFAULT_CONFIG.originalArmB;
    if (Math.abs(room.armA - origA) > 0.005 || Math.abs(room.armB - origB) > 0.005) {
      ctx.save();
      // Highlight added constriction strips softly
      if (room.armA < origA - 0.005) {
        ctx.fillStyle = 'rgba(239, 68, 68, 0.08)';
        ctx.fillRect(toSX(room.armA), toSY(room.armLenV), (origA - room.armA) * scale, (room.armLenV - room.armB) * scale);
      }
      if (room.armB < origB - 0.005) {
        ctx.fillStyle = 'rgba(239, 68, 68, 0.08)';
        ctx.fillRect(toSX(room.armA), toSY(origB), (room.armLenH - room.armA) * scale, (origB - room.armB) * scale);
      }
      // Highlight restored repair strip in emerald if repairCm > 0
      const { baseA, baseB } = currentBaseArms();
      if (room.armA > baseA + 0.005) {
        ctx.fillStyle = 'rgba(34, 197, 94, 0.16)';
        ctx.fillRect(toSX(baseA), toSY(room.armLenV), (room.armA - baseA) * scale, (room.armLenV - room.armB) * scale);
      }
      if (room.armB > baseB + 0.005) {
        ctx.fillStyle = 'rgba(34, 197, 94, 0.16)';
        ctx.fillRect(toSX(room.armA), toSY(room.armB), (room.armLenH - room.armA) * scale, (room.armB - baseB) * scale);
      }

      ctx.strokeStyle = 'rgba(156, 163, 175, 0.45)';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([5, 5]);
      ctx.beginPath();
      ctx.moveTo(toSX(origA), toSY(room.armLenV));
      ctx.lineTo(toSX(origA), toSY(origB));
      ctx.lineTo(toSX(room.armLenH), toSY(origB));
      ctx.stroke();
      ctx.restore();
    }

    // 4. Swept path envelope (for found route) OR partial attempt trail (for trapped)
    if (res.canExit && state.pathMetrics) {
      const envSteps = 44;
      ctx.save();
      ctx.fillStyle = 'rgba(56, 189, 248, 0.07)';
      for (let i = 0; i <= envSteps; i++) {
        const pose = samplePath(state.pathMetrics, i / envSteps);
        drawRectShape(pose, room.machineLength, room.machineWidth, toSX, toSY);
        ctx.fill();
      }
      // Centerline trail
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.42)';
      ctx.lineWidth = 2;
      ctx.setLineDash([5, 5]);
      ctx.beginPath();
      for (let i = 0; i < res.path.length; i++) {
        const p = res.path[i];
        if (i === 0) ctx.moveTo(toSX(p.x), toSY(p.y));
        else ctx.lineTo(toSX(p.x), toSY(p.y));
      }
      ctx.stroke();
      ctx.restore();
    } else if (!res.canExit && res.partialPath && res.partialPath.length > 1) {
      ctx.save();
      ctx.strokeStyle = res.verdict === 'impossible' ? 'rgba(239, 68, 68, 0.45)' : 'rgba(245, 158, 11, 0.45)';
      ctx.lineWidth = 2;
      ctx.setLineDash([4, 5]);
      ctx.beginPath();
      for (let i = 0; i < res.partialPath.length; i++) {
        const p = res.partialPath[i];
        if (i === 0) ctx.moveTo(toSX(p.x), toSY(p.y));
        else ctx.lineTo(toSX(p.x), toSY(p.y));
      }
      ctx.stroke();
      ctx.restore();
    }

    // 5. Crisp structural walls
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(4, Math.min(7, scale * 0.08));
    ctx.strokeStyle = '#d3d9e3';
    for (const seg of room.walls) {
      ctx.beginPath();
      ctx.moveTo(toSX(seg.x1), toSY(seg.y1));
      ctx.lineTo(toSX(seg.x2), toSY(seg.y2));
      ctx.stroke();
    }
    ctx.restore();

    // Inner corner subtle highlight ring when pinched or failing
    if (!res.canExit) {
      const cx = toSX(room.armA);
      const cy = toSY(room.armB);
      const color = res.verdict === 'impossible' ? '239, 68, 68' : '245, 158, 11';
      ctx.save();
      const pulse = ctx.createRadialGradient(cx, cy, 4, cx, cy, 44);
      pulse.addColorStop(0, 'rgba(' + color + ', 0.48)');
      pulse.addColorStop(1, 'rgba(' + color + ', 0)');
      ctx.fillStyle = pulse;
      ctx.beginPath();
      ctx.arc(cx, cy, 44, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgb(' + color + ')';
      ctx.beginPath();
      ctx.arc(cx, cy, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // 6. Labels: START, EXIT arrow, Arm A & Arm B dimension lines
    drawDimensionLabels(room, res, toSX, toSY, scale, cssW);

    // 7. Current machine pose (animated on pass; start + stuck ghost on fail)
    let activePose;
    if (res.canExit && state.pathMetrics) {
      // Faint start footprint reference when replay moves away
      if (state.progress > 0.03) {
        drawMachine(res.startPose, room.machineLength, room.machineWidth, toSX, toSY, scale, {
          fill: 'rgba(148, 163, 184, 0.08)',
          stroke: 'rgba(148, 163, 184, 0.35)',
          dashed: true,
          showDetails: false,
        });
      }
      activePose = samplePath(state.pathMetrics, state.progress);
      drawMachine(activePose, room.machineLength, room.machineWidth, toSX, toSY, scale, {
        fill: '#1e3a5f',
        accent: '#38bdf8',
        stroke: '#7dd3fc',
        showDetails: true,
      });

      // Live clearance connector from active pose to nearest wall
      const live = Engine.getPoseClearance(room, activePose.x, activePose.y, activePose.theta);
      dom.liveClearance.textContent = formatCm(live.clearance);
      if (live.nearestPoint && live.clearance < 0.25) {
        drawPinchConnector(live.nearestPoint, toSX, toSY, live.clearance < 0.03 ? '#f59e0b' : '#22c55e', formatCm(live.clearance));
      }
    } else {
      // Solid starting bay machine
      drawMachine(res.startPose, room.machineLength, room.machineWidth, toSX, toSY, scale, {
        fill: '#232a36',
        accent: '#94a3b8',
        stroke: '#cbd5e1',
        showDetails: true,
      });
      // Real A* stuck-attempt ghost at the corner
      if (res.bestPose && (Math.hypot(res.bestPose.x - res.startPose.x, res.bestPose.y - res.startPose.y) > 0.05)) {
        const failColor = res.verdict === 'impossible' ? '#ef4444' : '#f59e0b';
        drawMachine(res.bestPose, room.machineLength, room.machineWidth, toSX, toSY, scale, {
          fill: res.verdict === 'impossible' ? 'rgba(239, 68, 68, 0.20)' : 'rgba(245, 158, 11, 0.18)',
          stroke: failColor,
          dashed: true,
          showDetails: false,
        });
      }

      // Callout pill right inside the hatched corner block explaining the trap
      const cx = toSX(room.armA + (room.armLenH - room.armA) * 0.5);
      const cy = toSY(room.armB + (room.armLenV - room.armB) * 0.5);
      const text1 = res.verdict === 'impossible' ? 'CORNER BLOCKED' : 'NO ROUTE FOUND';
      const text2 = res.verdict === 'impossible'
        ? 'Short by ' + Math.abs(res.analysis.minAnalyticalClearance * 100).toFixed(1) + ' cm at ' + res.analysis.criticalThetaDeg.toFixed(0) + '°'
        : 'Gap ' + (res.analysis.minAnalyticalClearance * 100).toFixed(1) + ' cm (below grid)';
      drawCanvasCallout(cx, cy, text1, text2, res.verdict === 'impossible' ? '#ef4444' : '#f59e0b');

      dom.liveClearance.textContent =
        res.verdict === 'impossible'
          ? '−' + Math.abs(res.analysis.minAnalyticalClearance * 100).toFixed(1) + ' cm'
          : 'Unresolved';
    }

    ctx.restore();
  }

  function drawRectShape(pose, L, W, toSX, toSY) {
    const c = Engine.getRectCorners(pose.x, pose.y, pose.theta, L, W);
    ctx.beginPath();
    ctx.moveTo(toSX(c[0].x), toSY(c[0].y));
    ctx.lineTo(toSX(c[1].x), toSY(c[1].y));
    ctx.lineTo(toSX(c[2].x), toSY(c[2].y));
    ctx.lineTo(toSX(c[3].x), toSY(c[3].y));
    ctx.closePath();
  }

  function drawMachine(pose, L, W, toSX, toSY, scale, style) {
    ctx.save();
    drawRectShape(pose, L, W, toSX, toSY);
    ctx.fillStyle = style.fill;
    ctx.fill();
    ctx.lineWidth = style.dashed ? 1.8 : 2.2;
    ctx.strokeStyle = style.stroke;
    if (style.dashed) ctx.setLineDash([6, 4]);
    ctx.stroke();

    if (style.showDetails) {
      ctx.setLineDash([]);
      ctx.translate(toSX(pose.x), toSY(pose.y));
      ctx.rotate(-pose.theta);
      const pxL = L * scale;
      const pxW = W * scale;
      // Inner chassis accent stripe
      ctx.fillStyle = style.accent;
      ctx.globalAlpha = 0.25;
      ctx.fillRect(-pxL * 0.42, -pxW * 0.28, pxL * 0.84, pxW * 0.56);
      ctx.globalAlpha = 1;

      // Center crosshair
      ctx.strokeStyle = style.stroke;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(-4, 0); ctx.lineTo(4, 0);
      ctx.moveTo(0, -4); ctx.lineTo(0, 4);
      ctx.stroke();

      // Dimension label when large enough to stay crisp (kept right-side-up at all angles)
      if (pxL >= 78 && pxW >= 18) {
        const lbl = L.toFixed(2) + ' × ' + W.toFixed(2) + ' m';
        ctx.font = '600 ' + Math.max(9.5, Math.min(12, pxW * 0.48)) + 'px -apple-system, sans-serif';
        const flipText = Math.cos(pose.theta) < -0.15;
        if (flipText) ctx.rotate(Math.PI);
        const offsetX = Math.abs(Math.sin(pose.theta)) > 0.7 && !state.result.canExit
          ? (flipText ? -pxL * 0.14 : pxL * 0.14)
          : 0;
        const tw = ctx.measureText(lbl).width;
        ctx.fillStyle = 'rgba(17, 19, 23, 0.72)';
        roundRect(ctx, offsetX - tw * 0.5 - 5, -8, tw + 10, 16, 4);
        ctx.fill();
        ctx.fillStyle = '#f8fafc';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(lbl, offsetX, 0);
      }
    }
    ctx.restore();
  }

  function drawPinchConnector(pt, toSX, toSY, color, label) {
    const x1 = toSX(pt.rectX);
    const y1 = toSY(pt.rectY);
    const x2 = toSX(pt.x);
    const y2 = toSY(pt.y);
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x1, y1, 3.2, 0, Math.PI * 2);
    ctx.arc(x2, y2, 3.2, 0, Math.PI * 2);
    ctx.fill();

    // Small crisp badge offset away from the line
    const mx = (x1 + x2) * 0.5 + 10;
    const my = (y1 + y2) * 0.5 - 10;
    ctx.font = '700 11px -apple-system, sans-serif';
    const tw = ctx.measureText(label).width;
    ctx.fillStyle = 'rgba(17, 19, 23, 0.92)';
    roundRect(ctx, mx - 5, my - 9, tw + 10, 18, 5);
    ctx.fill();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = '#f8fafc';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, mx, my);
    ctx.restore();
  }

  function drawDimensionLabels(room, res, toSX, toSY, scale, cssW) {
    ctx.save();
    // START badge neatly inside top-left margin or removed to keep room header ultra clean
    ctx.font = '700 11px -apple-system, sans-serif';
    ctx.fillStyle = '#9aa3b2';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillText('START BAY', toSX(room.armA * 0.5), toSY(room.armLenV) - 34);

    // EXIT badge + arrow on the right
    const ex = toSX(room.armLenH) + 12;
    const ey = toSY(room.armB * 0.5);
    const exitColor = res.canExit ? '#4ade80' : '#f87171';
    ctx.fillStyle = exitColor;
    ctx.font = '700 12px -apple-system, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(res.canExit ? 'EXIT →' : 'EXIT', ex, ey);

    // Arm A width dimension bar neatly above the back wall so it never collides with the machine
    const aCol = room.armA < Engine.DEFAULT_CONFIG.originalArmA - 0.005 ? '#fca5a5' : '#cbd5e1';
    const topDimY = toSY(room.armLenV) - 18;
    ctx.save();
    ctx.strokeStyle = 'rgba(255,255,255,0.28)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(toSX(0), topDimY);
    ctx.lineTo(toSX(room.armA), topDimY);
    ctx.moveTo(toSX(0), topDimY - 4); ctx.lineTo(toSX(0), topDimY + 4);
    ctx.moveTo(toSX(room.armA), topDimY - 4); ctx.lineTo(toSX(room.armA), topDimY + 4);
    ctx.stroke();
    ctx.font = '700 11px -apple-system, sans-serif';
    const aLbl = 'Arm A: ' + room.armA.toFixed(2) + ' m';
    const aTw = ctx.measureText(aLbl).width;
    const aMx = (toSX(0) + toSX(room.armA)) * 0.5;
    ctx.fillStyle = 'rgba(20, 23, 28, 0.9)';
    roundRect(ctx, aMx - aTw * 0.5 - 6, topDimY - 10, aTw + 12, 18, 5);
    ctx.fill();
    ctx.fillStyle = aCol;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(aLbl, aMx, topDimY - 1);
    ctx.restore();

    const bCol = room.armB < Engine.DEFAULT_CONFIG.originalArmB - 0.005 ? '#fca5a5' : '#cbd5e1';
    const bArrowX = toSX(room.armLenH - 0.14);
    ctx.save();
    ctx.strokeStyle = 'rgba(255,255,255,0.28)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(bArrowX, toSY(0));
    ctx.lineTo(bArrowX, toSY(room.armB));
    ctx.moveTo(bArrowX - 4, toSY(0)); ctx.lineTo(bArrowX + 4, toSY(0));
    ctx.moveTo(bArrowX - 4, toSY(room.armB)); ctx.lineTo(bArrowX + 4, toSY(room.armB));
    ctx.stroke();

    ctx.font = '700 11px -apple-system, sans-serif';
    const bLbl = 'Arm B: ' + room.armB.toFixed(2) + ' m';
    const bTw = ctx.measureText(bLbl).width;
    const bPillW = bTw + 12;
    const bPillH = 18;
    const bCxIdeal = toSX(room.armLenH) + 10 + bPillW * 0.5;
    const bCx = Math.min(bCxIdeal, cssW - bPillW * 0.5 - 6);
    const bCy = Math.max(bPillH * 0.5 + 4, Math.min(toSY(room.armB) - 12, ey - 22));
    ctx.fillStyle = 'rgba(20, 23, 28, 0.9)';
    roundRect(ctx, bCx - bPillW * 0.5, bCy - bPillH * 0.5, bPillW, bPillH, 5);
    ctx.fill();
    ctx.fillStyle = bCol;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(bLbl, bCx, bCy);
    ctx.restore();

    // Bottom length scale cue
    ctx.strokeStyle = 'rgba(255,255,255,0.2)';
    ctx.lineWidth = 1.5;
    const sy = toSY(-0.28);
    ctx.beginPath();
    ctx.moveTo(toSX(0), sy);
    ctx.lineTo(toSX(room.armLenH), sy);
    ctx.moveTo(toSX(0), sy - 4); ctx.lineTo(toSX(0), sy + 4);
    ctx.moveTo(toSX(room.armLenH), sy - 4); ctx.lineTo(toSX(room.armLenH), sy + 4);
    ctx.stroke();
    ctx.fillStyle = '#6f7888';
    ctx.font = '600 11px -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText(room.armLenH.toFixed(1) + ' m outer wall', toSX(room.armLenH * 0.5), sy + 6);

    ctx.restore();
    void scale;
  }

  function drawDimArrow(x1, y1, x2, y2, label, color, vertical) {
    ctx.save();
    ctx.strokeStyle = 'rgba(255,255,255,0.28)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();

    ctx.font = '700 11px -apple-system, sans-serif';
    const tw = ctx.measureText(label).width;
    let mx = (x1 + x2) * 0.5;
    let my = (y1 + y2) * 0.5;
    if (vertical) {
      mx -= tw * 0.5 + 14;
    } else {
      my -= 14;
    }

    ctx.fillStyle = 'rgba(20, 23, 28, 0.88)';
    roundRect(ctx, mx - tw * 0.5 - 6, my - 9, tw + 12, 18, 5);
    ctx.fill();
    ctx.fillStyle = color;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, mx, my);
    ctx.restore();
  }

  function drawCanvasCallout(cx, cy, title, sub, color) {
    ctx.save();
    const w = 186;
    const h = 54;
    ctx.fillStyle = 'rgba(17, 19, 23, 0.9)';
    roundRect(ctx, cx - w * 0.5, cy - h * 0.5, w, h, 10);
    ctx.fill();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.fillStyle = color;
    ctx.font = '800 12px -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(title, cx, cy - 10);

    ctx.fillStyle = '#e5e7eb';
    ctx.font = '600 12px -apple-system, sans-serif';
    ctx.fillText(sub, cx, cy + 10);
    ctx.restore();
  }

  function roundRect(c, x, y, w, h, r) {
    c.beginPath();
    c.moveTo(x + r, y);
    c.arcTo(x + w, y, x + w, y + h, r);
    c.arcTo(x + w, y + h, x, y + h, r);
    c.arcTo(x, y + h, x, y, r);
    c.arcTo(x, y, x + w, y, r);
    c.closePath();
  }

  // ------------------------------------------------------------
  // Event Wiring
  // ------------------------------------------------------------
  for (const btn of dom.revBtns) {
    // Check revision cache: avoid stale dots when resetting or changing custom sizes
    btn.addEventListener('click', () => {
      const id = btn.dataset.rev;
      if (id) setRevision(id, true);
    });
  }

  dom.btnPlay.addEventListener('click', () => {
    if (state.playing) stopPlayback();
    else startPlayback();
  });

  dom.btnRestart.addEventListener('click', () => {
    if (!state.result || !state.result.canExit) return;
    stopPlayback();
    state.progress = 0;
    dom.scrubber.value = '0';
    render();
    startPlayback();
  });

  dom.scrubber.addEventListener('input', () => {
    if (!state.pathMetrics) return;
    stopPlayback();
    state.progress = Number(dom.scrubber.value) / 1000;
    updatePlayButtonUI();
    render();
  });

  for (const btn of dom.speedBtns) {
    btn.addEventListener('click', () => {
      state.speed = Number(btn.dataset.speed) || 1;
      for (const b of dom.speedBtns) b.classList.toggle('is-active', b === btn);
    });
  }

  for (const btn of dom.armBtns) {
    btn.addEventListener('click', () => {
      state.repairArm = btn.dataset.arm === 'a' ? 'a' : 'b';
      updateRepairUI();
      runActiveCheck({ autoPlay: false });
    });
  }

  dom.repairSlider.addEventListener('input', () => {
    scheduleRepairCheck(Number(dom.repairSlider.value));
  });

  dom.btnStepMinus.addEventListener('click', () => {
    scheduleRepairCheck(state.repairCm - 1);
  });

  dom.btnStepPlus.addEventListener('click', () => {
    scheduleRepairCheck(state.repairCm + 1);
  });

  dom.btnJumpPass.addEventListener('click', () => {
    const { baseA, baseB } = currentBaseArms();
    const info = state.thresholdCache[getThresholdKey(baseA, baseB, state.repairArm)];
    if (info && info.solverThresholdCm !== null) {
      state.repairCm = Math.min(MAX_REPAIR_CM, info.solverThresholdCm);
      clearTimeout(state.debounceTimer);
      renderRepairPanelOnly();
      runActiveCheck({ autoPlay: true });
    }
  });

  function setCustomFeedback(text, kind) {
    if (!dom.customFeedback) return;
    dom.customFeedback.classList.remove('is-error', 'is-ok');
    if (!text) {
      dom.customFeedback.textContent = '';
      dom.customFeedback.hidden = true;
      return;
    }
    dom.customFeedback.textContent = text;
    if (kind === 'error') dom.customFeedback.classList.add('is-error');
    else if (kind === 'ok') dom.customFeedback.classList.add('is-ok');
    dom.customFeedback.hidden = false;
  }

  dom.btnApplyCustom.addEventListener('click', () => {
    const rawL = dom.inputLength.value.trim();
    const rawW = dom.inputWidth.value.trim();
    const L = Number(rawL);
    const W = Number(rawW);
    if (rawL === '' || !Number.isFinite(L) || L < 0.4 || L > 4.0) {
      setCustomFeedback(
        'Enter a length between 0.40 m and 4.00 m (got "' + (rawL || 'blank') + '"). Current size was kept.',
        'error'
      );
      return;
    }
    if (rawW === '' || !Number.isFinite(W) || W < 0.15 || W > 1.6) {
      setCustomFeedback(
        'Enter a width between 0.15 m and 1.60 m (got "' + (rawW || 'blank') + '"). Current size was kept.',
        'error'
      );
      return;
    }
    const roundedL = Math.round(L * 100) / 100;
    const roundedW = Math.round(W * 100) / 100;
    state.machineLength = roundedL;
    state.machineWidth = roundedW;
    state.repairCm = 0;
    dom.inputLength.value = roundedL.toFixed(2);
    dom.inputWidth.value = roundedW.toFixed(2);
    dom.chipDims.textContent = roundedL.toFixed(2) + ' × ' + roundedW.toFixed(2) + ' m';
    state.revCache = {};
    state.thresholdCache = {};
    state.thresholdScanToken++;
    clearTimeout(state.thresholdScanTimer);
    clearTimeout(state.debounceTimer);
    setCustomFeedback(
      'Applied ' + roundedL.toFixed(2) + ' × ' + roundedW.toFixed(2) + ' m and reset repair width to +0 cm.',
      'ok'
    );
    refreshRevisionDots();
    runActiveCheck({ autoPlay: false });
  });

  dom.btnResetDefault.addEventListener('click', () => {
    state.machineLength = Engine.DEFAULT_CONFIG.machineLength;
    state.machineWidth = Engine.DEFAULT_CONFIG.machineWidth;
    dom.inputLength.value = state.machineLength.toFixed(2);
    dom.inputWidth.value = state.machineWidth.toFixed(2);
    dom.chipDims.textContent = state.machineLength.toFixed(2) + ' × ' + state.machineWidth.toFixed(2) + ' m';
    state.repairCm = 0;
    state.revCache = {};
    state.thresholdCache = {};
    state.thresholdScanToken++;
    clearTimeout(state.thresholdScanTimer);
    clearTimeout(state.debounceTimer);
    setCustomFeedback('');
    refreshRevisionDots();
    setRevision('original', false);
  });

  // Keyboard shortcuts (Space = play/pause, 1-4 = revisions)
  window.addEventListener('keydown', (e) => {
    if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
    if (e.code === 'Space') {
      e.preventDefault();
      if (state.playing) stopPlayback();
      else startPlayback();
    } else if (e.key === '1') setRevision('original', true);
    else if (e.key === '2') setRevision('editA', true);
    else if (e.key === '3') setRevision('editB', true);
    else if (e.key === '4') setRevision('editAB', false);
  });

  window.addEventListener('resize', () => render());

  // Initial boot: compute all 4 revision badges and show Original ready to play
  refreshRevisionDots();
  setRevision('original', false);
})();
