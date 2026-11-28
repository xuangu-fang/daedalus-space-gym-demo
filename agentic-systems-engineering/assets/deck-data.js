/* Fills S15 from demos/lunar-prospector/lp-metrics.js (generated). No number on that slide is typed by hand. */
(function () {
  var M = window.LP_METRICS, t = document.getElementById('lpTable'), f = document.getElementById('lpFinding'); if (!M || !t) return;
  var S = M.summary, P = M.paired, n = M.n_seeds, pm = function (s, d) { return s.mean.toFixed(d) + ' ± ' + s.sd.toFixed(d); };
  var rows = '<tr><th>' + n + ' 组配对种子 · 均值 ± SD</th><th class="num">RMSE</th><th class="num">90% 覆盖</th><th class="num">已判定</th><th class="num">错判率</th></tr>';
  rows += '<tr><td>初始信念（仅轨道粗观测）</td><td class="num">' + pm(S.initial.rmse, 3) + '</td><td class="num">' + S.initial.coverage90.mean.toFixed(2) + '</td><td class="num">' + S.initial.decided_fraction.mean.toFixed(2) + '</td><td class="num">' + S.initial.wrong_decision_rate.mean.toFixed(3) + '</td></tr>';
  [['fixed', 'Fixed 固定路线'], ['voi', 'VoI 信息价值规划'], ['adaptive', 'Adaptive 自适应原型']].forEach(function (p) { var s = S[p[0]];
    rows += '<tr><td>' + p[1] + '</td><td class="num">' + pm(s.rmse, 3) + '</td><td class="num">' + s.coverage90.mean.toFixed(2) + '</td><td class="num">' + s.decided_fraction.mean.toFixed(2) + '</td><td class="num">' + s.wrong_decision_rate.mean.toFixed(3) + '</td></tr>'; });
  t.innerHTML = rows;
  var vf = P.voi_minus_fixed.rmse, av = P.adaptive_minus_voi.rmse, txt = '<strong class="ink">同预算结果（合成，' + n + ' 组种子）：</strong>';
  txt += 'VoI 的 RMSE 在 ' + vf.a_lower_count + '/' + vf.n + ' 组中低于固定路线；';
  if (av.a_lower_count > av.n / 2) txt += '加入失配诊断的自适应原型在 ' + av.a_lower_count + '/' + av.n + ' 组中进一步低于 VoI。<strong class="ink">这是系统能力增量（多了诊断与校准工具），不是“Agent 更聪明”的证明。</strong>';
  else txt += '加入失配诊断与再校准的自适应原型<strong class="amber">没有超过 VoI</strong>（仅 ' + av.a_lower_count + '/' + av.n + ' 组更低）。<strong class="ink">成熟基线很强——Agent 的增量必须被证明，而不是被假设。</strong>';
  f.innerHTML = txt; var sd = document.getElementById('lpSeed'); if (sd) sd.textContent = M.demo_seed;
})();
