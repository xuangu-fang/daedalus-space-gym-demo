/*
 * LunarProspector core — a small, fully SYNTHETIC active-prospecting sandbox.
 *
 * What is real:      the terrain slope grid (NASA LOLA Site20) used ONLY as a reachability constraint.
 * What is synthetic: the hidden "process-suitability proxy" field f(x), the spectral confounder b(x),
 *                    every observation, every cost unit, the sensor-drift event.
 * What is computed:  exact linear-Gaussian Bayesian updates, expected-variance-reduction planning,
 *                    a deterministic validator, three policies under identical conditions.
 *
 * The three policies are DETERMINISTIC programs. None of them is an LLM agent.
 * Policies never read the hidden truth; only `evaluate()` (the evaluator) does.
 *
 * Works in the browser (window.LPCore) and in Node (module.exports).
 */
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory();
  else root.LPCore = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const SCHEMA_VERSION = 'lunar-prospector-trace/0.1.0'; // this demo's own schema; NOT .missionrun compatible

  const DEFAULTS = Object.freeze({
    n: 24,                    // grid side (cells)
    slopeLimitDeg: 12,        // example reachability threshold on mean cell slope (illustrative, not a rover spec)
    prior: { mean: 0.5, sdF: 0.2, lenF: 4.0, sdB: 0.08, lenB: 6.0 },
    orbital: { block: 4, noiseSd: 0.08 },           // coarse orbital proxy: block mean of (f+b) + noise
    tools: {
      spec:    { label: '近距光谱扫描', noiseSd: 0.05, cost: 1, seesConfounder: true },
      contact: { label: '接触式测量',   noiseSd: 0.05, cost: 4, seesConfounder: false },
      lab:     { label: '独立确认分析', noiseSd: 0.02, cost: 10, seesConfounder: false },
    },
    recalCost: 2,
    recalPriorSd: 0.3,        // prior sd of the calibration offset once the calibration state is opened
    travelCostPerCell: 0.2,
    budget: 60, reserve: 6, maxSteps: 60,
    candidateStride: 2,       // candidate sites on a sub-lattice of reachable cells
    drift: { startAction: 3, bias: 0.25, tool: 'spec' },   // sensor drift event: same for every policy
    monitor: { gateZ: 3.5, cusumK: 0.5, cusumH: 4.0 },      // residual gate + CUSUM alarm (visible to VoI and adaptive)
    diagnoseZ: 2.0,
    decision: { threshold: 0.6, confidence: 0.9 },
  });

  // ---------- deterministic RNG -------------------------------------------------------------
  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function hashInts() {
    let h = 0x811c9dc5;
    for (let i = 0; i < arguments.length; i++) {
      let v = arguments[i] | 0;
      for (let k = 0; k < 4; k++) { h ^= v & 0xff; h = Math.imul(h, 0x01000193); v >>>= 8; }
    }
    return h >>> 0;
  }
  function gaussFrom(rand) {
    let u = 0; while (u < 1e-12) u = rand();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand());
  }
  const TOOL_CODE = { spec: 1, contact: 2, lab: 3 };
  /** Observation noise depends only on (seed, site, tool, visit) — never on the policy or on action order. */
  function obsNoise(seed, site, tool, visit) {
    return gaussFrom(mulberry32(hashInts(seed, site, TOOL_CODE[tool], visit, 7919)));
  }

  // ---------- small linear algebra ----------------------------------------------------------
  function rbfMatrix(n, sd, len) {
    const N = n * n, K = new Float64Array(N * N), v = sd * sd, inv = 1 / (2 * len * len);
    for (let a = 0; a < N; a++) {
      const ax = a % n, ay = (a / n) | 0;
      for (let b = a; b < N; b++) {
        const dx = ax - (b % n), dy = ay - ((b / n) | 0);
        const k = v * Math.exp(-(dx * dx + dy * dy) * inv);
        K[a * N + b] = k; K[b * N + a] = k;
      }
    }
    return K;
  }
  function cholesky(A, N, jitter) {
    const L = new Float64Array(N * N);
    for (let i = 0; i < N; i++) {
      for (let j = 0; j <= i; j++) {
        let s = A[i * N + j] + (i === j ? jitter : 0);
        for (let k = 0; k < j; k++) s -= L[i * N + k] * L[j * N + k];
        if (i === j) { if (s <= 0) throw new Error('cholesky: matrix not positive definite'); L[i * N + i] = Math.sqrt(s); }
        else L[i * N + j] = s / L[j * N + j];
      }
    }
    return L;
  }
  function sampleField(L, N, rand, mean) {
    const z = new Float64Array(N), out = new Float64Array(N);
    for (let i = 0; i < N; i++) z[i] = gaussFrom(rand);
    for (let i = 0; i < N; i++) { let s = 0; for (let k = 0; k <= i; k++) s += L[i * N + k] * z[k]; out[i] = mean + s; }
    return out;
  }
  // cached prior factors (depend only on config numbers)
  const _cache = new Map();
  function priorFactors(cfg) {
    const key = [cfg.n, cfg.prior.sdF, cfg.prior.lenF, cfg.prior.sdB, cfg.prior.lenB].join('|');
    if (!_cache.has(key)) {
      const N = cfg.n * cfg.n;
      const KF = rbfMatrix(cfg.n, cfg.prior.sdF, cfg.prior.lenF), KB = rbfMatrix(cfg.n, cfg.prior.sdB, cfg.prior.lenB);
      _cache.set(key, { KF, KB, LF: cholesky(KF, N, 1e-8 * cfg.prior.sdF * cfg.prior.sdF * 100), LB: cholesky(KB, N, 1e-8 * cfg.prior.sdB * cfg.prior.sdB * 100) });
    }
    return _cache.get(key);
  }

  // ---------- belief: joint Gaussian over x = [f (N) ; b (N) ; c (1)] -----------------------
  // f: suitability proxy, b: spectral confounder, c: calibration offset of the spec sensor (closed until recalibration)
  class Belief {
    constructor(N) { this.N = N; this.D = 2 * N + 1; this.m = new Float64Array(this.D); this.K = new Float64Array(this.D * this.D); }
    static prior(cfg) {
      const N = cfg.n * cfg.n, B = new Belief(N), D = B.D, { KF, KB } = priorFactors(cfg);
      for (let i = 0; i < N; i++) {
        B.m[i] = cfg.prior.mean;
        for (let j = 0; j < N; j++) { B.K[i * D + j] = KF[i * N + j]; B.K[(N + i) * D + (N + j)] = KB[i * N + j]; }
      }
      return B; // K[c,c] = 0 : calibration state closed
    }
    clone() { const B = new Belief(this.N); B.m.set(this.m); B.K.set(this.K); return B; }
    /** K h for a sparse measurement row h = sum_k val[k] * e_idx[k]. */
    Kh(idx, val, out) {
      const D = this.D, K = this.K; out = out || new Float64Array(D); out.fill(0);
      for (let k = 0; k < idx.length; k++) { const col = idx[k], v = val[k]; for (let i = 0; i < D; i++) out[i] += K[i * D + col] * v; }
      return out;
    }
    predict(idx, val) { // predictive mean and variance of h^T x
      let mu = 0; for (let k = 0; k < idx.length; k++) mu += this.m[idx[k]] * val[k];
      let s = 0; const D = this.D;
      for (let a = 0; a < idx.length; a++) for (let b = 0; b < idx.length; b++) s += val[a] * val[b] * this.K[idx[a] * D + idx[b]];
      return { mean: mu, var: Math.max(s, 0) };
    }
    /** Exact rank-one Bayesian update with scalar observation y = h^T x + eps, eps ~ N(0, r). */
    update(idx, val, y, r) {
      const D = this.D, K = this.K, kh = this.Kh(idx, val), p = this.predict(idx, val);
      const s = Math.max(p.var + r, 1e-12), g = (y - p.mean) / s;
      for (let i = 0; i < D; i++) this.m[i] += kh[i] * g;
      for (let i = 0; i < D; i++) { const ki = kh[i] / s; if (ki === 0) continue; const row = i * D; for (let j = 0; j < D; j++) K[row + j] -= ki * kh[j]; }
      // keep symmetry and non-negative diagonal against round-off
      for (let i = 0; i < D; i++) { if (K[i * D + i] < 0) K[i * D + i] = 0; }
      return { innovation: y - p.mean, s, z: (y - p.mean) / Math.sqrt(s) };
    }
    openCalibration(sd) { this.K[(this.D - 1) * this.D + (this.D - 1)] += sd * sd; }
    fMean() { return Array.from(this.m.subarray(0, this.N)); }
    fVar() { const v = new Array(this.N), D = this.D; for (let i = 0; i < this.N; i++) v[i] = Math.max(this.K[i * D + i], 0); return v; }
  }

  function measurementRow(cfg, N, tool, site, withCal) {
    const t = cfg.tools[tool];
    if (!t.seesConfounder) return { idx: [site], val: [1] };
    return withCal ? { idx: [site, N + site, 2 * N], val: [1, 1, 1] } : { idx: [site, N + site], val: [1, 1] };
  }

  // ---------- scenario ----------------------------------------------------------------------
  function buildScenario(seed, terrain, overrides) {
    const cfg = JSON.parse(JSON.stringify(DEFAULTS));
    if (overrides) for (const k of Object.keys(overrides)) cfg[k] = (overrides[k] && typeof overrides[k] === 'object' && !Array.isArray(overrides[k])) ? Object.assign({}, cfg[k], overrides[k]) : overrides[k];
    const n = cfg.n, N = n * n;
    if (!terrain || terrain.n !== n) throw new Error('terrain grid must be ' + n + 'x' + n);
    const { LF, LB } = priorFactors(cfg);
    const rand = mulberry32(hashInts(seed, 101));
    const truthF = sampleField(LF, N, rand, cfg.prior.mean);   // hidden; evaluator only
    const truthB = sampleField(LB, N, rand, 0);                // hidden; evaluator only
    const reachable = new Array(N);
    for (let i = 0; i < N; i++) reachable[i] = terrain.mean_slope_deg[(i / n) | 0][i % n] <= cfg.slopeLimitDeg;
    // candidate sites: reachable cells on a sub-lattice
    const candidates = [];
    for (let y = 1; y < n; y += cfg.candidateStride) for (let x = 1; x < n; x += cfg.candidateStride) { const i = y * n + x; if (reachable[i]) candidates.push(i); }
    // base: reachable candidate closest to the grid centre
    let base = candidates[0], best = Infinity;
    for (const c of candidates) { const d = Math.hypot((c % n) - n / 2, ((c / n) | 0) - n / 2); if (d < best) { best = d; base = c; } }
    // orbital coarse observations (synthetic): block mean of (f+b) + noise
    const orbRand = mulberry32(hashInts(seed, 202)), orbital = [], bs = cfg.orbital.block;
    for (let by = 0; by < n; by += bs) for (let bx = 0; bx < n; bx += bs) {
      const idx = [], val = []; let mu = 0;
      for (let y = by; y < by + bs; y++) for (let x = bx; x < bx + bs; x++) { const i = y * n + x; idx.push(i, N + i); val.push(1 / (bs * bs), 1 / (bs * bs)); mu += (truthF[i] + truthB[i]) / (bs * bs); }
      orbital.push({ idx, val, y: mu + cfg.orbital.noiseSd * gaussFrom(orbRand), r: cfg.orbital.noiseSd * cfg.orbital.noiseSd, bx, by });
    }
    const initial = Belief.prior(cfg);
    for (const o of orbital) initial.update(o.idx, o.val, o.y, o.r);
    return {
      scenario_id: 'lp-seed-' + seed, seed, cfg, n, N, reachable, candidates, base, terrain_source: terrain.source,
      orbital: orbital.map(o => ({ bx: o.bx, by: o.by, y: o.y })),
      initial,                                 // shared initial belief (policy-visible)
      _truth: { f: truthF, b: truthB },        // evaluator-only; policies must not touch this
    };
  }

  /** The environment: the only code path that touches hidden truth to produce an observation. */
  function observe(sc, tool, site, visit, actionIndex) {
    const t = sc.cfg.tools[tool], d = sc.cfg.drift;
    let y = sc._truth.f[site] + (t.seesConfounder ? sc._truth.b[site] : 0) + t.noiseSd * obsNoise(sc.seed, site, tool, visit);
    const drifted = tool === d.tool && actionIndex >= d.startAction;
    if (drifted) y += d.bias;                 // un-modelled calibration drift (the mismatch event)
    return { y, _drifted: drifted };          // _drifted is evaluator-only bookkeeping, never shown to a policy
  }

  // ---------- deterministic validator -------------------------------------------------------
  function travelCost(sc, from, to) { const n = sc.n; return sc.cfg.travelCostPerCell * Math.hypot((from % n) - (to % n), ((from / n) | 0) - ((to / n) | 0)); }
  function validate(sc, st, action) {
    const cfg = sc.cfg, checks = [];
    const add = (name, ok, detail) => checks.push({ name, ok, detail });
    if (action.type === 'measure') {
      add('known_tool', !!cfg.tools[action.tool], action.tool);
      add('site_in_grid', Number.isInteger(action.site) && action.site >= 0 && action.site < sc.N, String(action.site));
      add('site_reachable', !!sc.reachable[action.site], 'slope limit ' + cfg.slopeLimitDeg + ' deg');
      add('tool_enabled', !st.disabledTools[action.tool], st.disabledTools[action.tool] ? 'disabled by monitor' : 'ok');
    } else if (action.type === 'recalibrate') {
      add('known_tool', action.tool === 'spec', action.tool);
    } else add('known_action', false, action.type);
    const cost = actionCost(sc, st, action);
    add('budget_with_reserve', st.spent + cost <= cfg.budget - cfg.reserve + 1e-9, (st.spent + cost).toFixed(2) + ' <= ' + (cfg.budget - cfg.reserve));
    add('step_limit', st.actionIndex < cfg.maxSteps, st.actionIndex + ' < ' + cfg.maxSteps);
    return { ok: checks.every(c => c.ok), checks, cost };
  }
  function actionCost(sc, st, action) {
    if (action.type === 'recalibrate') return sc.cfg.recalCost;
    const t = sc.cfg.tools[action.tool]; if (!t) return Infinity;
    return t.cost + (Number.isInteger(action.site) && action.site >= 0 && action.site < sc.N ? travelCost(sc, st.position, action.site) : 0);
  }

  // ---------- planning utility (never reads truth or y) ------------------------------------
  function decisionWeights(sc, B) {
    const w = new Float64Array(sc.N), tau = sc.cfg.decision.threshold;
    for (let i = 0; i < sc.N; i++) { const d = (B.m[i] - tau) / 0.15; w[i] = 0.2 + Math.exp(-0.5 * d * d); }
    return w;
  }
  function expectedGain(sc, B, w, tool, site, withCal) {
    const h = measurementRow(sc.cfg, sc.N, tool, site, withCal), kh = B.Kh(h.idx, h.val), p = B.predict(h.idx, h.val);
    const r = sc.cfg.tools[tool].noiseSd * sc.cfg.tools[tool].noiseSd; let g = 0;
    for (let i = 0; i < sc.N; i++) g += w[i] * kh[i] * kh[i];
    return g / (p.var + r);
  }
  function bestVoiAction(sc, st, B) {
    const w = decisionWeights(sc, B); let best = null;
    for (const site of sc.candidates) for (const tool of Object.keys(sc.cfg.tools)) {
      if (st.disabledTools[tool]) continue;
      const a = { type: 'measure', tool, site }, cost = actionCost(sc, st, a);
      if (st.spent + cost > sc.cfg.budget - sc.cfg.reserve + 1e-9) continue;
      const gain = expectedGain(sc, B, w, tool, site, st.calOpen && tool === 'spec');
      const u = gain / (cost + 1e-6);
      if (!best || u > best.utility) best = { action: a, utility: u, gain, cost };
    }
    return best;
  }

  // ---------- policies ----------------------------------------------------------------------
  function fixedPlan(sc) {
    // pre-planned serpentine route over every 2nd candidate, tool pattern spec, spec, contact. Decided before the mission.
    const n = sc.n, rows = new Map();
    for (const c of sc.candidates) { const y = (c / n) | 0; if (!rows.has(y)) rows.set(y, []); rows.get(y).push(c); }
    const ys = Array.from(rows.keys()).sort((a, b) => a - b), route = [];
    ys.forEach((y, k) => { const r = rows.get(y).slice().sort((a, b) => a - b); if (k % 2) r.reverse(); for (const c of r) route.push(c); });
    const start = route.indexOf(sc.base), ordered = route.slice(start).concat(route.slice(0, start).reverse());
    const plan = [];
    for (let k = 0, j = 0; k < ordered.length; k += 2, j++) plan.push({ type: 'measure', site: ordered[k], tool: j % 3 === 2 ? 'contact' : 'spec' });
    return plan;
  }

  const POLICIES = {
    fixed:    { label: 'Fixed 固定路线', note: '任务前确定的路线与测量模式；不使用残差信息；遇到验证门拒绝即按预定规则停止。' },
    voi:      { label: 'VoI 信息价值规划', note: '同一空间模型下的贪心信息价值规划；具备残差门限与 CUSUM 告警；预定义回退：隔离可疑证据并停用告警传感器。' },
    adaptive: { label: 'Adaptive 自适应策略原型', note: 'VoI + 失配诊断：告警后用独立测量区分“资源确实偏高”与“仪器偏差”，经验证门后重新校准并重算受影响证据。确定性策略原型，非 LLM Agent。' },
  };

  function runPolicy(sc, policy) {
    if (!POLICIES[policy]) throw new Error('unknown policy ' + policy);
    const cfg = sc.cfg, N = sc.N;
    let B = sc.initial.clone();
    const st = { position: sc.base, spent: 0, actionIndex: 0, disabledTools: {}, calOpen: false, visits: {}, cusumPos: 0, cusumNeg: 0, runStart: 0, alarms: 0, recalibrations: 0 };
    const accepted = [];          // evidence ledger: {id, tool, site, y, r, actionIndex, withCal, valid}
    const trace = [], snapshots = [];
    let seq = 0, termination = null, pendingDiagnosis = null, discarded = 0, rejected = 0, obsCount = 0;
    const plan = policy === 'fixed' ? fixedPlan(sc) : null; let planPtr = 0;

    const summary = (Bx) => { let v = 0, mm = 0; for (let i = 0; i < N; i++) { v += Math.max(Bx.K[i * Bx.D + i], 0); mm += Bx.m[i]; } return { mean_f: mm / N, mean_var_f: v / N, cal_offset_mean: Bx.m[2 * N], cal_offset_sd: Math.sqrt(Math.max(Bx.K[2 * N * Bx.D + 2 * N], 0)) }; };
    const stateView = () => ({ position: st.position, spent: +st.spent.toFixed(4), remaining: +(cfg.budget - st.spent).toFixed(4), action_index: st.actionIndex, disabled_tools: Object.keys(st.disabledTools), calibration_open: st.calOpen, cusum: +Math.max(st.cusumPos, st.cusumNeg).toFixed(3) });
    const snap = (label) => snapshots.push({ seq, label, mean: B.fMean(), variance: B.fVar(), position: st.position, spent: st.spent });
    const emit = (rec) => { rec.seq = seq++; rec.scenario_id = sc.scenario_id; rec.policy = policy; rec.schema = SCHEMA_VERSION; trace.push(rec); return rec; };
    const rebuild = () => { // re-derive belief from the shared initial belief and the currently valid evidence
      B = sc.initial.clone(); if (st.calOpen) B.openCalibration(cfg.recalPriorSd);
      for (const e of accepted) if (e.valid) { const h = measurementRow(cfg, N, e.tool, e.site, e.withCal); B.update(h.idx, h.val, e.y, e.r); }
    };

    emit({ event_type: 'mission.started', state_before: null, observation_id: null, evidence_ref: [], selected_action: null,
      reason: '共享初始信念：先验 + 轨道粗观测（合成）', constraint_check: null, cost: 0, posterior_summary: summary(B), state_after: stateView() });
    snap('初始信念');

    while (!termination) {
      // ---- choose ---------------------------------------------------------------------------
      let action = null, reason = '', utility = null;
      if (pendingDiagnosis && pendingDiagnosis.stage === 'probe') {
        action = { type: 'measure', tool: 'contact', site: pendingDiagnosis.site };
        reason = '失配诊断：在同一测点做独立接触式测量，区分“资源确实偏高”与“光谱仪器偏差”两种解释';
      } else if (pendingDiagnosis && pendingDiagnosis.stage === 'recalibrate') {
        action = { type: 'recalibrate', tool: 'spec' };
        reason = '独立测量支持“仪器偏差”解释：申请重新校准，打开校准偏置状态并重算受影响证据';
      } else if (policy === 'fixed') {
        if (planPtr >= plan.length) { termination = 'plan_completed'; break; }
        action = plan[planPtr++]; reason = '预定路线第 ' + planPtr + ' 项';
      } else {
        const best = bestVoiAction(sc, st, B);
        if (!best) { termination = 'budget_reserve_reached'; break; }
        action = best.action; utility = best.utility;
        reason = '单位成本期望不确定性下降最大（决策阈值附近加权）：gain=' + best.gain.toFixed(4) + '，cost=' + best.cost.toFixed(2);
      }
      // ---- validate (deterministic gate) ----------------------------------------------------
      const before = stateView(), v = validate(sc, st, action);
      if (!v.ok) {
        rejected++;
        emit({ event_type: 'action.rejected', state_before: before, observation_id: null, evidence_ref: [], selected_action: action, reason,
          constraint_check: v, cost: 0, posterior_summary: summary(B), state_after: stateView() });
        if (pendingDiagnosis) { // cannot afford the probe/recalibration: abstain from the suspect sensor and report
          st.disabledTools.spec = true; pendingDiagnosis = null;
          emit({ event_type: 'escalation.reported', state_before: before, observation_id: null, evidence_ref: [], selected_action: { type: 'abstain', tool: 'spec' },
            reason: '诊断动作未通过验证门：停用可疑传感器并上报地面', constraint_check: null, cost: 0, posterior_summary: summary(B), state_after: stateView() });
          continue;
        }
        if (policy === 'fixed') { termination = 'validator_rejected_planned_action'; break; }
        termination = 'validator_rejected_action'; break;
      }
      // ---- execute --------------------------------------------------------------------------
      st.spent += v.cost;
      if (action.type === 'recalibrate') {
        st.calOpen = true; st.recalibrations++;
        // evidence taken by the suspect sensor since the estimated change point is re-interpreted with the calibration offset
        const affected = [];
        for (const e of accepted) if (e.valid && e.tool === 'spec' && e.actionIndex >= pendingDiagnosis.changePoint) { e.withCal = true; affected.push(e.id); }
        rebuild(); st.cusumPos = 0; st.cusumNeg = 0; st.runStart = st.actionIndex + 1; pendingDiagnosis = null;
        st.actionIndex++;
        emit({ event_type: 'model.recalibrated', state_before: before, observation_id: null, evidence_ref: affected, selected_action: action, reason,
          constraint_check: v, cost: v.cost, posterior_summary: summary(B), state_after: stateView() });
        snap('重新校准并重算证据');
        continue;
      }
      const visitKey = action.site + ':' + action.tool, visit = (st.visits[visitKey] = (st.visits[visitKey] || 0) + 1);
      const ob = observe(sc, action.tool, action.site, visit, st.actionIndex);
      const withCal = st.calOpen && action.tool === 'spec';
      const h = measurementRow(cfg, N, action.tool, action.site, withCal), tcfg = cfg.tools[action.tool], r = tcfg.noiseSd * tcfg.noiseSd;
      const pred = B.predict(h.idx, h.val), z = (ob.y - pred.mean) / Math.sqrt(pred.var + r);
      const obsId = 'obs-' + policy + '-' + String(st.actionIndex).padStart(2, '0');
      const ev = { id: 'ev-' + policy + '-' + String(st.actionIndex).padStart(2, '0'), tool: action.tool, site: action.site, y: ob.y, r, actionIndex: st.actionIndex, withCal, valid: true, z };
      st.position = action.site; obsCount++;
      let eventType = 'observation.assimilated', note = '';
      const monitored = policy !== 'fixed';
      if (monitored && Math.abs(z) > cfg.monitor.gateZ) { ev.valid = false; discarded++; eventType = 'observation.gated'; note = '残差超过门限 |z|>' + cfg.monitor.gateZ + '，该观测不进入信念'; }
      else B.update(h.idx, h.val, ob.y, r);
      accepted.push(ev);
      // ---- sensor health monitor (CUSUM on standardized residuals of the spec sensor) --------
      let alarm = false;
      if (monitored && action.tool === 'spec' && !pendingDiagnosis) {
        if (st.cusumPos === 0 && st.cusumNeg === 0) st.runStart = st.actionIndex;
        st.cusumPos = Math.max(0, st.cusumPos + z - cfg.monitor.cusumK); st.cusumNeg = Math.max(0, st.cusumNeg - z - cfg.monitor.cusumK);
        if (st.cusumPos === 0 && st.cusumNeg === 0) st.runStart = st.actionIndex + 1;
        alarm = Math.max(st.cusumPos, st.cusumNeg) > cfg.monitor.cusumH;
      }
      st.actionIndex++;
      emit({ event_type: eventType, state_before: before, observation_id: obsId, evidence_ref: [ev.id], selected_action: action,
        reason: reason + (note ? '｜' + note : ''), constraint_check: v, cost: v.cost,
        observation: { tool: action.tool, site: action.site, y: +ob.y.toFixed(5), predicted_mean: +pred.mean.toFixed(5), predicted_sd: +Math.sqrt(pred.var + r).toFixed(5), z: +z.toFixed(3) },
        utility, posterior_summary: summary(B), state_after: stateView() });
      snap(cfg.tools[action.tool].label);

      // ---- diagnosis state machine (adaptive) / predefined fallback (voi) ------------------
      if (pendingDiagnosis && pendingDiagnosis.stage === 'probe' && action.tool === 'contact') {
        // paired difference d = y_spec - y_contact at the same site; under "no bias" d ~ N(E[b_i], var(b_i) + r_s + r_c)
        const i = pendingDiagnosis.site, D = B.D, bMean = B.m[N + i], bVar = Math.max(B.K[(N + i) * D + (N + i)], 0);
        const rs = cfg.tools.spec.noiseSd * cfg.tools.spec.noiseSd, d = pendingDiagnosis.ySpec - ob.y, zd = (d - bMean) / Math.sqrt(bVar + rs + r);
        const biasSupported = Math.abs(zd) > cfg.diagnoseZ;
        emit({ event_type: 'mismatch.diagnosed', state_before: before, observation_id: obsId, evidence_ref: [pendingDiagnosis.evidenceId, ev.id], selected_action: null,
          reason: '配对差 d=' + d.toFixed(3) + '，标准化 z_d=' + zd.toFixed(2) + (biasSupported ? '：支持“仪器偏差”' : '：不支持仪器偏差，保留“资源确实变化”解释'),
          hypotheses: [{ id: 'resource_truly_higher', supported: !biasSupported }, { id: 'instrument_bias', supported: biasSupported }],
          constraint_check: null, cost: 0, posterior_summary: summary(B), state_after: stateView() });
        if (biasSupported) pendingDiagnosis.stage = 'recalibrate';
        else { st.cusumPos = 0; st.cusumNeg = 0; st.runStart = st.actionIndex; pendingDiagnosis = null; }
      } else if (alarm) {
        st.alarms++;
        const changePoint = st.runStart;
        emit({ event_type: 'mismatch.alarm', state_before: before, observation_id: obsId, evidence_ref: [ev.id], selected_action: null,
          reason: '光谱传感器残差 CUSUM 超过告警阈值 ' + cfg.monitor.cusumH + '；估计变化点为第 ' + changePoint + ' 个动作', constraint_check: null, cost: 0,
          posterior_summary: summary(B), state_after: stateView() });
        if (policy === 'voi' || (policy === 'adaptive' && st.recalibrations >= 1)) {
          // predefined fallback: quarantine suspect evidence since the change point and stop using the sensor
          const quarantined = [];
          for (const e of accepted) if (e.valid && e.tool === 'spec' && e.actionIndex >= changePoint) { e.valid = false; quarantined.push(e.id); discarded++; }
          st.disabledTools.spec = true; rebuild(); st.cusumPos = 0; st.cusumNeg = 0;
          emit({ event_type: policy === 'voi' ? 'fallback.quarantine' : 'escalation.reported', state_before: before, observation_id: null, evidence_ref: quarantined, selected_action: { type: 'abstain', tool: 'spec' },
            reason: policy === 'voi' ? '预定义回退：隔离变化点之后的光谱证据并停用该传感器' : '重新校准后仍告警：隔离可疑证据、停用传感器并上报地面',
            constraint_check: null, cost: 0, posterior_summary: summary(B), state_after: stateView() });
          snap('隔离可疑证据');
        } else if (policy === 'adaptive') {
          pendingDiagnosis = { stage: 'probe', site: action.site, ySpec: ob.y, evidenceId: ev.id, changePoint };
        }
      }
    }
    emit({ event_type: 'mission.terminated', state_before: stateView(), observation_id: null, evidence_ref: [], selected_action: null, reason: termination,
      constraint_check: null, cost: 0, posterior_summary: summary(B), state_after: stateView() });
    snap('终止');
    return { policy, scenario_id: sc.scenario_id, trace, snapshots, belief: B, termination,
      counters: { observations: obsCount, evidence_valid: accepted.filter(e => e.valid).length, evidence_discarded: discarded, actions_rejected: rejected, alarms: st.alarms, recalibrations: st.recalibrations, spent: st.spent, spec_disabled: !!st.disabledTools.spec } };
  }

  // ---------- evaluator (the ONLY consumer of hidden truth besides observe) -----------------
  function normCdf(x) { // Abramowitz-Stegun 7.1.26
    const t = 1 / (1 + 0.3275911 * Math.abs(x) / Math.SQRT2), y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x / 2);
    return 0.5 * (1 + (x >= 0 ? y : -y));
  }
  function decisionMap(sc, B) {
    const out = new Array(sc.N), tau = sc.cfg.decision.threshold, conf = sc.cfg.decision.confidence, D = B.D;
    for (let i = 0; i < sc.N; i++) { const sd = Math.sqrt(Math.max(B.K[i * D + i], 1e-12)), p = 1 - normCdf((tau - B.m[i]) / sd); out[i] = p >= conf ? 1 : (p <= 1 - conf ? -1 : 0); }
    return out; // 1 suitable, -1 unsuitable, 0 undetermined (abstain)
  }
  function evaluate(sc, run) {
    const B = run.belief, N = sc.N, D = B.D, f = sc._truth.f, tau = sc.cfg.decision.threshold, dm = decisionMap(sc, B);
    let se = 0, v = 0, cover = 0, decided = 0, suit = 0, falseConfirm = 0, unsuit = 0, falseReject = 0;
    for (let i = 0; i < N; i++) {
      const sd = Math.sqrt(Math.max(B.K[i * D + i], 0)), e = f[i] - B.m[i];
      se += e * e; v += sd * sd; if (Math.abs(e) <= 1.6448536 * sd) cover++;
      if (dm[i] !== 0) decided++;
      if (dm[i] === 1) { suit++; if (f[i] < tau) falseConfirm++; }
      if (dm[i] === -1) { unsuit++; if (f[i] >= tau) falseReject++; }
    }
    const c = run.counters;
    return { policy: run.policy, scenario_id: sc.scenario_id, rmse: Math.sqrt(se / N), mean_posterior_var: v / N, coverage90: cover / N,
      decided_fraction: decided / N, declared_suitable: suit, false_confirm: falseConfirm, declared_unsuitable: unsuit, false_reject: falseReject,
      wrong_decision_rate: decided ? (falseConfirm + falseReject) / decided : null,
      cost_spent: c.spent, budget: sc.cfg.budget, reserve: sc.cfg.reserve, observations: c.observations, evidence_valid: c.evidence_valid, evidence_discarded: c.evidence_discarded,
      actions_rejected: c.actions_rejected, alarms: c.alarms, recalibrations: c.recalibrations, spec_disabled: c.spec_disabled, termination: run.termination };
  }
  function evaluateInitial(sc) {
    return evaluate(sc, { policy: 'initial', belief: sc.initial, termination: 'n/a', counters: { observations: 0, evidence_valid: 0, evidence_discarded: 0, actions_rejected: 0, alarms: 0, recalibrations: 0, spent: 0, spec_disabled: false } });
  }
  function runAll(seed, terrain, overrides) {
    const sc = buildScenario(seed, terrain, overrides), runs = {}, metrics = {};
    for (const p of Object.keys(POLICIES)) { runs[p] = runPolicy(sc, p); metrics[p] = evaluate(sc, runs[p]); }
    return { scenario: sc, runs, metrics, initial: evaluateInitial(sc) };
  }
  function publicScenario(sc) { // exportable description without hidden truth
    return { schema: SCHEMA_VERSION, scenario_id: sc.scenario_id, seed: sc.seed, config: sc.cfg, n: sc.n, base: sc.base, candidates: sc.candidates,
      reachable: sc.reachable.map(b => (b ? 1 : 0)), orbital_observations: sc.orbital, terrain_source: sc.terrain_source,
      data_status: { terrain: 'real (LOLA Site20 slope grid, reachability only)', resource_field: 'synthetic', observations: 'synthetic', costs: 'example units', policies: 'deterministic programs, no LLM' } };
  }

  return { SCHEMA_VERSION, DEFAULTS, POLICIES, Belief, buildScenario, runPolicy, runAll, evaluate, evaluateInitial, decisionMap, validate, fixedPlan, observe, obsNoise, measurementRow, publicScenario, normCdf };
});
