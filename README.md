# Daedalus SpaceGym · 中文可视化 Demo

这个公开仓库只用于展示 Daedalus SpaceGym 的交互式工程探索观测站，不包含核心仿真与搜索源码。

[打开在线 Observatory](https://xuangu-fang.github.io/daedalus-space-gym-demo/)

- [Agentic closed loop（F0→F1→F2）](https://xuangu-fang.github.io/daedalus-space-gym-demo/agent-loop-v1/)
- [F1 真实历元轨迹提升](https://xuangu-fang.github.io/daedalus-space-gym-demo/f1-promotion-v1/f1_report.html)
- [F0 架构搜索与失败回放](https://xuangu-fang.github.io/daedalus-space-gym-demo/observatory-v1/report.html)

## 当前展示内容

- 48 个候选月球采样返回任务架构；
- 质量与架构复杂度搜索分布；
- F0 成功/失败筛选与失败图谱；
- 所选候选方案的任务拓扑和阶段质量账本；
- 按实际评估顺序进行的探索过程回放；
- 可复现的运行配置、行动轨迹和 provenance。
- SPICE + PyKEP 的 Earth→Moon 真实历元 Lambert 轨迹；
- topology-aware 的 LOI/直接月面下降映射与 F0/F1 偏差。
- DeepSeek 类型化提案与 F0 失败驱动拓扑变异；
- TudatPy F2 N 体到达反驳、子 revision 和受限目标修正。

当前结果中共有 23 个候选方案通过 F0 筛选。最佳候选为 `lor_staged_lander + cryogenic + methalox`，IMLEO 约为 1139.4 kg。

## 证据边界

F0 使用解析近似和理想火箭方程进行架构级筛选。页面中的轨道图是任务结构示意，不是基于真实历元的准确轨迹，也不代表工程认证。

当前 F2 仅覆盖出站 N 体到达界面与受限注入修正；后续仍需完整返回段、Monte Carlo、有限燃烧与 GMAT F3 独立交叉验证。

## 可复现文件

`observatory-v1/` 中保留：

- `results.json`
- `actions.jsonl`
- `run_manifest.json`
- `mission.yaml`
- `report.html`
