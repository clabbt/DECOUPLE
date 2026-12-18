/* DECOUPLE · app-engine.js
 * Processing engine module.
 *  - Worker path: Blob Worker running the generated core bundle; progress/cancel via
 *    postMessage; the Worker processes the transferred copy in place (one pixel buffer).
 *  - Main-thread fallback: the same core pipeline driven by its async generator API, so
 *    handoff / sample / decoy / regions / interference stages yield to the browser paint
 *    loop and the progress bar updates smoothly.
 *  - Both paths keep the main-thread working copy intact until success, so "取消处理"
 *    can always return to editing. A monotonic run token guards every await boundary.
 */
(function (root) {
  'use strict';
  var NS = root.DecoupleApp = root.DecoupleApp || {};

  NS.createEngine = function (ctx) {
    'use strict';

    var state = ctx.state, Core = ctx.Core;
    var clamp = ctx.clamp, nextTick = ctx.nextTick, setProgress = ctx.setProgress;
    var toast = ctx.toast, announce = ctx.announce, logEvent = ctx.logEvent;
    var applyPhaseUI = ctx.applyPhaseUI, releaseWorkPixels = ctx.releaseWorkPixels;
    var effectiveRegions = ctx.effectiveRegions, isProcessAllowed = ctx.isProcessAllowed;
    var updateHandoffUI = ctx.updateHandoffUI, PARAMS_VERSION = ctx.PARAMS_VERSION;

    function rgbCss(c) { return 'rgb(' + c[0] + ',' + c[1] + ',' + c[2] + ')'; }

    function buildPipelineParams() {
      if (state.mode === 'hard') {
        return { fill: state.fill, color: state.color.slice() };
      }
      return {
        sampleBand: 10,
        decoyType: state.decoyType,
        blockSize: state.blockSize
      };
    }

    function buildInterferenceConfig() {
      return {
        enabled: !!state.interference,
        alpha: state.alpha / 100,
        scale: state.scale,
        blur: state.blur,
        fullFrame: !!state.interferenceFull
      };
    }

    function glyphRenderer(spec) {
      var c = document.createElement('canvas');
      c.width = spec.width; c.height = spec.height;
      var gctx = c.getContext('2d', { willReadFrequently: true });
      gctx.fillStyle = rgbCss(spec.background);
      gctx.fillRect(0, 0, c.width, c.height);
      gctx.textAlign = 'center';
      gctx.textBaseline = 'middle';
      for (var i = 0; i < spec.glyphs.length; i++) {
        var g = spec.glyphs[i];
        gctx.save();
        gctx.translate(g.x, g.y);
        gctx.rotate(g.rot);
        gctx.font = '700 ' + g.size + 'px "Helvetica Neue", Arial, "PingFang SC", "Microsoft YaHei", sans-serif';
        gctx.fillStyle = rgbCss(g.color);
        gctx.fillText(g.char, 0, 0);
        gctx.restore();
      }
      var data = gctx.getImageData(0, 0, c.width, c.height).data;
      c.width = 0; c.height = 0;
      return data;
    }

    var workerSeq = 0;
    var workerJob = null;
    /* Monotonic token for processHandoff() invocations. An invocation that was
     * superseded (cancelled during a yield, then restarted by a new invocation)
     * must bail out even though state.phase is 'processing' again. */
    var processSeq = 0;
    var activeProcessSeq = 0;
    var activeMain = null;

    function workerAvailable() {
      if (window.__DECOUPLE_DISABLE_WORKER__) return false;
      if (typeof window.DECOUPLE_WORKER_SOURCE !== 'string' || !window.DECOUPLE_WORKER_SOURCE) return false;
      if (typeof Worker !== 'function' || typeof Blob !== 'function') return false;
      if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return false;
      return true;
    }

    function disposeWorkerJob(job) {
      if (!job) return;
      try {
        if (job.worker) {
          job.worker.onmessage = null;
          job.worker.onerror = null;
          job.worker.terminate();
        }
      } catch (e) { /* ignore */ }
      if (job.url) {
        try { URL.revokeObjectURL(job.url); } catch (e) { /* ignore */ }
        job.url = null;
      }
    }

    /* Terminate any in-flight worker and drop its references (no state change). */
    function cancelWorkerJob() {
      if (!workerJob) return null;
      var job = workerJob;
      workerJob = null;
      job.settled = true;
      disposeWorkerJob(job);
      return job;
    }

    /* 52..58 handoff, 60..66 sample, 67..77 decoy, 78..86 regions, 88/90 interference.
     * 90 is the ceiling of the processing band: locked reports 90 ("待保存") and
     * export reports 100, so progress never moves backwards. */
    function applyPipelineProgress(stage, done, total) {
      var frac = total > 0 ? clamp(done / total, 0, 1) : 0;
      if (stage === 'handoff') {
        setProgress(52 + Math.round(frac * 6), '正在移交画布…');
      } else if (stage === 'sample') {
        setProgress(60 + Math.round(frac * 6), '正在采样环境…');
      } else if (stage === 'decoy') {
        setProgress(67 + Math.round(frac * 10), '正在生成遮挡…');
      } else if (stage === 'regions') {
        setProgress(78 + Math.round(frac * 8), '正在覆盖区域…');
      } else if (stage === 'interference') {
        setProgress(done >= total ? 90 : 88, '正在叠加干扰…');
      }
    }

    function onWorkerMessage(job, ev) {
      if (!job || job.settled) return;
      var msg = ev && ev.data;
      if (!msg || msg.id !== job.id) return;
      if (job.epoch !== state.sessionEpoch) {
        if (workerJob === job) cancelWorkerJob();
        return;
      }
      if (msg.type === 'progress') {
        if (state.phase !== 'processing') return;
        applyPipelineProgress(msg.stage, msg.done, msg.total);
        return;
      }
      if (msg.type === 'done') {
        job.settled = true;
        workerJob = null;
        disposeWorkerJob(job);
        if (state.phase !== 'processing' || activeProcessSeq !== job.seq) return;
        /* One-way handoff: the main-thread work copy is overwritten and released. */
        releaseWorkPixels();
        state.canvasPixels = new Uint8ClampedArray(msg.buffer);
        state.audit = msg.audit;
        state.processResult = msg.result;
        state.selected = -1;
        state.lastRun = { engine: 'worker', elapsedMs: Date.now() - job.startedAt, modeLog: job.modeLog };
        lockAfterHandoff(job.W, job.H, job.regions, job.modeLog);
        return;
      }
      if (msg.type === 'error') {
        job.settled = true;
        workerJob = null;
        disposeWorkerJob(job);
        if (state.phase !== 'processing' || activeProcessSeq !== job.seq) return;
        if (msg.fallback) {
          /* Worker environment cannot run this job (e.g. no OffscreenCanvas for
           * glyph decoys). The main-thread work copy is still intact: run there. */
          runMainThreadPipeline(job.W, job.H, job.regions, job.modeLog, job.params, job.seeds, job.interference, 'worker-fallback', job.mode, job.seq);
          return;
        }
        if (msg.stage === 'handoff') {
          /* Outside-only handoff failed before anything was released: work copy is intact. */
          state.phase = 'editing';
          state.lastRun = { engine: 'worker', elapsedMs: Date.now() - job.startedAt, error: msg.message };
          applyPhaseUI();
          toast('处理失败：' + msg.message, true);
          return;
        }
        releaseWorkPixels();
        state.canvasPixels = msg.buffer ? new Uint8ClampedArray(msg.buffer) : null;
        state.audit = msg.audit || null;
        state.phase = 'error';
        state.lastRun = { engine: 'worker', elapsedMs: Date.now() - job.startedAt, error: msg.message };
        applyPhaseUI();
        logEvent('处理失败 · ' + job.modeLog + ' · v' + PARAMS_VERSION);
        toast('处理失败：' + msg.message, true);
      }
    }

    /* A Worker that fails to boot or throws outside our protocol (e.g. a browser
     * without OffscreenCanvas, or a restrictive embedding) must not strand the
     * user: fall back to the main-thread path with the intact work copy. */
    function onWorkerFailure(job, ev) {
      if (!job || job.settled) return;
      if (ev && typeof ev.preventDefault === 'function') ev.preventDefault();
      job.settled = true;
      workerJob = null;
      disposeWorkerJob(job);
      if (job.epoch !== state.sessionEpoch || state.phase !== 'processing' || activeProcessSeq !== job.seq) return;
      runMainThreadPipeline(job.W, job.H, job.regions, job.modeLog, job.params, job.seeds, job.interference, 'worker-fallback', job.mode, job.seq);
    }

    function startWorkerJob(W, H, regions, mode, params, seeds, interference, modeLog, runSeq) {
      var url = null;
      var worker;
      try {
        var blob = new Blob([window.DECOUPLE_WORKER_SOURCE], { type: 'application/javascript' });
        url = URL.createObjectURL(blob);
        worker = new Worker(url);
      } catch (err) {
        if (url) { try { URL.revokeObjectURL(url); } catch (e) { /* ignore */ } }
        return false;
      }
      var src = state.workPixels;
      var workCopy;
      try {
        /* The worker gets a copy; the main-thread working copy stays intact so a
         * cancelled or failed job can return to editing without data loss. The
         * Worker reuses this buffer in place, so only two full pixel buffers exist. */
        workCopy = src.slice();
      } catch (err) {
        try { worker.terminate(); } catch (e) { /* ignore */ }
        try { URL.revokeObjectURL(url); } catch (e) { /* ignore */ }
        return false;
      }
      var id = ++workerSeq;
      var job = {
        id: id, worker: worker, url: url, epoch: state.sessionEpoch,
        W: W, H: H, regions: regions, mode: mode, params: params, seeds: seeds, interference: interference,
        modeLog: modeLog, startedAt: Date.now(), settled: false, seq: runSeq
      };
      workerJob = job;
      worker.onmessage = function (ev) { onWorkerMessage(job, ev); };
      worker.onerror = function (ev) { onWorkerFailure(job, ev); };
      try {
        worker.postMessage({
          type: 'process', id: id, width: W, height: H, workBuffer: workCopy.buffer,
          regions: regions, mode: mode, params: params, interference: interference, seeds: seeds
        }, [workCopy.buffer]);
      } catch (err) {
        cancelWorkerJob();
        return false;
      }
      return true;
    }

    function lockAfterHandoff(W, H, regions, modeLog) {
      state.phase = 'locked';
      applyPhaseUI();
      logEvent('打码完成 · ' + modeLog + ' · v' + PARAMS_VERSION + ' · ' + (regions.length ? regions.length + ' 区域' : '全画面 · 0 区域'), regions);
      toast('打码完成');
      announce('打码完成，可以保存图片。');
    }

    /* Main-thread fallback driven by the async generator pipeline. Every stage/slice
     * yields to setTimeout(0), so the browser can paint progress between steps and
     * the user can cancel mid-run. The work copy is released only on success. */
    async function runMainThreadPipeline(W, H, regions, modeLog, params, seeds, interference, engineLabel, mode, runSeq) {
      var startedAt = Date.now();
      if (mode !== 'hard' && mode !== 'decoy') mode = state.mode;
      var src = state.workPixels;
      if (!src || src.length !== W * H * 4) {
        state.phase = 'editing';
        applyPhaseUI();
        toast('工作副本不可用，请重新导入图片', true);
        return;
      }
      var epoch = state.sessionEpoch;
      function isActive() {
        return activeProcessSeq === runSeq && state.phase === 'processing' && state.sessionEpoch === epoch;
      }
      var audit = Core.createAudit();
      var newPixels = null;
      var handoffDone = false;
      activeMain = { engine: engineLabel, startedAt: startedAt, runSeq: runSeq };
      /* Rejecting with a private sentinel stops the generator driver as soon as a
       * cancel/reset happens instead of computing the remaining stages only to throw
       * the result away. Progress is also gated by isActive() so a cancelled run can
       * never overwrite the editing-phase progress bar. */
      var ABORT = {};
      function onStageProgress(stage, done, total) {
        if (isActive()) applyPipelineProgress(stage, done, total);
      }
      function yieldToHost() {
        if (!isActive()) return Promise.reject(ABORT);
        return nextTick(0);
      }
      try {
        newPixels = await Core.buildOutsideOnlyPixelsAsync({
          width: W, height: H, regions: regions, audit: audit,
          readSegment: function (x, y, lenBytes) {
            var start = (y * W + x) * 4;
            return src.subarray(start, start + lenBytes);
          },
          onProgress: onStageProgress,
          onYield: yieldToHost
        });
        if (!isActive()) { newPixels = null; return; }
        handoffDone = true;

        var result = await Core.decouplePixelsAsync({
          width: W, height: H, pixels: newPixels, regions: regions, mode: mode,
          params: params, interference: interference,
          seeds: seeds, glyphRenderer: glyphRenderer, audit: audit,
          onProgress: onStageProgress,
          onYield: yieldToHost
        });
        if (!isActive()) { newPixels = null; return; }

        activeMain = null;
        /* One-way handoff completes only now: overwrite and release the work copy
         * after the replacement canvas is ready (same cancel guarantee as Worker). */
        releaseWorkPixels();
        src = null;
        state.canvasPixels = newPixels;
        state.audit = audit;
        state.processResult = result;
        state.selected = -1;
        state.lastRun = { engine: engineLabel, elapsedMs: Date.now() - startedAt, modeLog: modeLog };
        lockAfterHandoff(W, H, regions, modeLog);
      } catch (err) {
        if (activeMain && activeMain.runSeq === runSeq) activeMain = null;
        if (err === ABORT || !isActive()) { newPixels = null; return; }
        var message = err && err.message ? err.message : String(err);
        if (handoffDone && newPixels) {
          releaseWorkPixels();
          src = null;
          state.canvasPixels = newPixels;
          state.audit = audit;
          state.phase = 'error';
          state.lastRun = { engine: engineLabel, elapsedMs: Date.now() - startedAt, error: message };
          applyPhaseUI();
          logEvent('处理失败 · ' + modeLog + ' · v' + PARAMS_VERSION);
          toast('处理失败：' + message, true);
        } else {
          /* Handoff failed before anything was released: work copy is intact. */
          state.phase = 'editing';
          state.lastRun = { engine: engineLabel, elapsedMs: Date.now() - startedAt, error: message };
          applyPhaseUI();
          toast('处理失败：' + message, true);
        }
      }
    }

    function cancelProcessing() {
      if (state.phase !== 'processing') return false;
      activeProcessSeq = 0;
      var mainInfo = activeMain;
      activeMain = null;
      var job = cancelWorkerJob();
      /* A cancel can arrive during a paint yield before the worker exists, or while
       * the async main-thread pipeline is mid-stage. Both return to editing; the
       * pending pipeline invocation bails out on its token check. */
      state.phase = 'editing';
      state.lastRun = job
        ? { engine: 'worker', elapsedMs: Date.now() - job.startedAt, canceled: true }
        : mainInfo
          ? { engine: mainInfo.engine, elapsedMs: Date.now() - mainInfo.startedAt, canceled: true }
          : { engine: 'pending', canceled: true };
      applyPhaseUI();
      logEvent('已取消打码 · 返回框选');
      toast('已取消打码');
      announce('已取消打码，可继续编辑框选。');
      return true;
    }

    async function processHandoff() {
      if (state.phase !== 'editing') return;
      if (!isProcessAllowed()) {
        toast(state.interference && !state.interferenceFull ? '请框选区域，或将范围改为全画面' : '请先框选至少一个区域', true);
        return;
      }
      if (!state.confirmPending) {
        state.confirmPending = true;
        updateHandoffUI();
        toast('再次点击确认打码');
        return;
      }
      state.confirmPending = false;
      var runSeq = ++processSeq;
      activeProcessSeq = runSeq;
      state.phase = 'processing';
      state.lastRun = null;
      applyPhaseUI();

      await nextTick(40);
      if (activeProcessSeq !== runSeq || state.phase !== 'processing') return; /* cancelled or superseded while yielding */
      var W = state.width, H = state.height;
      var regions = effectiveRegions();
      var src = state.workPixels;
      if (!src || src.length !== W * H * 4) {
        if (activeProcessSeq === runSeq) activeProcessSeq = 0;
        state.phase = 'editing';
        applyPhaseUI();
        toast('工作副本不可用，请重新导入图片', true);
        return;
      }

      setProgress(52, '正在准备处理…');
      await nextTick(0);
      if (activeProcessSeq !== runSeq || state.phase !== 'processing') return;

      var mode = state.mode;
      var modeLog = mode + (state.interference ? '+interference' + (state.interferenceFull ? '-full' : '') : '');
      if (!regions.length && state.interference) modeLog = 'interference-full';
      var params = buildPipelineParams();
      var interference = buildInterferenceConfig();
      var seeds = {
        decoy: Core.createSeed(),
        hard: Core.createSeed(),
        interference: Core.createSeed()
      };

      if (workerAvailable() && startWorkerJob(W, H, regions, mode, params, seeds, interference, modeLog, runSeq)) {
        return;
      }
      runMainThreadPipeline(W, H, regions, modeLog, params, seeds, interference, 'main', mode, runSeq);
    }

    function reset() {
      activeProcessSeq = 0;
      activeMain = null;
      cancelWorkerJob();
    }

    return { processHandoff: processHandoff, cancelProcessing: cancelProcessing, reset: reset };
  };
})(window);
