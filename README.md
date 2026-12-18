# QuantumAgentApp

异构量子智能体平台——对话式交互 + 真机 QPU + GPU/CPU 计算节点 + 实时可视化。

## 概述

本平台提供前后端完整框架，让量子领域智能体（量子校准、算法设计、容错编程等）以**插件**形式接入，通过对话页面完成从问题建模、算法设计、量子线路生成到真机执行的全流程。

### 核心能力

| 能力 | 说明 |
|------|------|
| **对话式编排** | orchestrator 编排 Agent 自主调度领域专家（`dispatch_agent`，深度=1） |
| **真机 QPU** | logicalcloud 实拉真机（MQ02/AGate-100 等 10 台），量子步真实提交执行，SABRE 噪声自适应路由 |
| **计算节点执行** | A100/H100 GPU 节点 node worker——classical 步携带 Python code 真实子进程执行（后端只分发） |
| **可视化** | IBM 风格芯片拓扑（云端标定 T1/T2/保真度着色）、量子线路 SVG、计数直方图、DAG 时间线 Gantt |
| **主/子线程分层** | Codex 风格独立子线程抽屉——主线程只显示子代理调用行，思考全文/输出/工具参数/时间线在子线程查看 |
| **持久化** | SQLite（零依赖标准库，WAL，重启不丢） |
| **多模型** | OpenAI 格式 + Anthropic 格式双 provider，管理页面可视化管理渠道池 |

### ChemFlow 量子化学子 Agent

`chemflow` 以 App 自带插件安装在 `bundled_plugins/chemflow/`，由
orchestrator 通过 `dispatch_agent` 自动分派。插件清单、提示词和 ChemFlow
CLI 源码都在仓库内，管理 API 将其识别为 `installed`（不可卸载，可禁用），
不再依赖相邻 `Qchemflow` 目录或用户 PATH 中的安装。

首次部署先初始化插件自己的 Python 3.11 运行时：

```bash
./bundled_plugins/chemflow/bootstrap-runtime.sh
```

该脚本同时安装 node worker 所需的 FastAPI/Uvicorn，使 PySCF 与 ChemFlow
共用 App 内依赖边界。平台通过独立 CLI 子进程调用该运行时，不把其 Python
3.11/PySCF 依赖混入后端 Python 3.12 虚拟环境。命令按 `[chemflow].command`、`QAP_CHEMFLOW_COMMAND`、
`bundled_plugins/chemflow/.venv/bin/chemflow` 的顺序发现；MCP 服务不会随本
仓库自动挂载。节点 worker 也应使用同一个 App 内解释器，以便 classical
PySCF 步与 ChemFlow 依赖保持一致。

真实执行流程：

1. `chemflow_catalog` 查看应用目录；
2. `chemflow_draft` 生成未签名 TaskSpec（写入 `data/chemflow/drafts/`）；
3. 人类带外审查，并用 App 内 ChemFlow `task freeze` 签名目标、门控与预算；
4. `chemflow_run(task_file, public_key_file)` 校验签名、执行计算，并读回
   `data/chemflow/runs/` 下的 `summary.json` 与 `report.md`。

平台不保存私钥、不代替人工签名。缺少执行桥、签名任务或公钥时，ChemFlow
子 Agent 必须列出前置条件，不能虚构模拟结果。CPU 模拟结果来自真实计算；
QPU 执行仍需额外配置云端凭据。

直接测试 App 内 `examples/` 时，可在对话中把示例当作验收基准，例如：

- `请参照 App 自带 ChemFlow example h2_pes.py 的 H₂/STO-3G 设置，真实计算
  R=0.6/0.8/1.0/1.4/2.0 Å 的 HF、CCSD、FCI 能量，并列出对照表；运行后读取
  execution.stdout 核对，不要估算。`
- `请参照 lih_active_space.py 的 LiH CAS(2e,3o) 设置，真实计算 CASCI 能量，
  并核对 sector_diag_numpy 与 CASCI 的差值；没有真实输出就说明失败原因。`

`query_task_results` 对每个步骤返回 `execution`（classical 节点真实输出与
退出信息）和 `counts`（quantum 真实测量）。Agent 必须读取
`execution.stdout` 中的计算表，不能在缺少输出时猜测能量。

### QCL 量子化学语言执行（Agent 写化学语言并真跑）

`chemflow` 子 Agent 还能直接写并执行 **QCL**——Qchemflow 仓库 `qcl/` 下的
「Python 内嵌量子化学语言」（`@qcl.workflow` + `compile()` + `plan.run()`）。
平台给它一个专属工具 `run_qcl(code, timeout_s?)`：把 Agent 写的完整 QCL
脚本放进独立 Python 3.11 运行时子进程真实执行，回传 stdout/stderr/退出码/
耗时；失败时模型读 stderr 自行改代码重跑，绝不臆造数值。

`run_qcl` 只对 `chemflow` 子 Agent 可见可调（其他专家得到结构化拒绝），与
`chemflow_*` 工具一致。运行时自动发现顺序：`[chemflow].qcl_python` →
环境变量 `QAP_QCL_PYTHON` → App 同级 `Qchemflow/.venv/bin/python`（本地与
服务器同布局）。未发现时工具如实返回「QCL runtime is unavailable」。

QCL 运行时需要先构建 Rust 扩展（`maturin`），在 Qchemflow 检出内：

```bash
# 首次：安装 Rust（含镜像）与构建依赖
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal
source "$HOME/.cargo/env"
cd Qchemflow && .venv/bin/python -m pip install maturin cloudpickle opt_einsum
# 构建并安装 qcl-chemistry（pyo3 扩展，需 PYO3_PYTHON 指向该 venv）
PYO3_PYTHON="$PWD/.venv/bin/python" .venv/bin/python -m maturin develop \
  --manifest-path qcl/Cargo.toml --release
# 冒烟：H₂ STO-3G 的 FCI 能量应约 -1.1373 Ha
.venv/bin/python qcl/apps/h2_ground.py
```

可选配置（`config.toml` 的 `[chemflow]`）：`qcl_python`（显式解释器路径）、
`qcl_workdir`（默认 `data/qcl`）、`qcl_timeout_seconds`（默认 120）。

## 快速开始

### 后端

```bash
cd backend
python3 -m venv .venv && source .venv/bin/activate
pip install -e ".[dev,hardware]"
PYTHONPATH=src uvicorn qap.main:app --port 8000
```

生产启动会自动读取仓库同级的 `secrets/*.env`（也可用
`QAP_SECRETS_DIR` 指定目录）；显式进程环境优先。源码、`config.toml` 与
启动命令只登记变量名或文件路径，不保存密钥值。

### 前端

```bash
cd frontend
npm install && npm run dev    # http://localhost:5173
```

登录后打开 `/#/molecule-studio` 可进入分子画板。开发环境的完整地址为
<http://localhost:5173/#/molecule-studio>。直接打开链接时会先检查登录状态，
登录成功后回到画板。点击常驻左侧导航的「分子画板」进入，
点击「对话」可返回会话。

画板把 QCL 源码和计算结果放在左侧，把可编辑的 Ketcher 画板与 3Dmol 预览放在右侧。
拖动分隔条可调整大小。通过「上传文件」拖入 XYZ、PDB、MOL2、SDF、MOL 或选择示例，
多帧文件可切换结构。「下载分子」可导出 3D XYZ、2D MOL、3D SDF 或编辑器中的 Python 源码。

- 「让 Agent 写代码」或「让 Agent 修改」将要求、现有源码和选定的附加信息发到平台会话。
  这轮请求及其子任务只允许委派和交付 QCL。打开返回的代码卡片后可继续修改。
  对已运行的 Agent 程序，仅按同一条消息的同一运行编号恢复对应的输出，不会自动重跑。
- 「运行代码」提交当前编辑器原文。预览滑块、选中的图表点、导入或手绘的结构不会暗中修改程序。
  要使用右侧结构，可通过「写入 QCL」生成新的单点计算程序，或让 Agent 将其整合到原有任务。
- 结果区支持原始日志、交互曲线、数据表及 PNG。带结构的数据点可以联动画板。
  当前会话内离开画板再返回时保留源码、最近一次运行和有效的独立结构。刷新或退出前请先下载需要的内容。
- 12 个程序包括 4 个基础示例和 8 个有机分子示例。后者涵盖稠合芳烃、噻吩链长、
  刚性二面角扫描、有机药物和有限链段的候选构象，仅用于演示 CPU RHF/STO-3G 计算。
  坐标预先生成，数值由运行时计算。轨道能隙不可直接当作光学激发能或体材料带隙。

执行用户程序需要单独配置 [Linux 隔离运行环境](backend/docs/studio-runner-deployment.md)。
默认关闭，未配置时仍可编辑和预览。平台登录、会话和 Agent 原有执行环境独立。
已在本机隔离环境验证 12 个示例，N₂ 键长扫描同时产生 8 个联动点和 1 张 PNG。
本次前端 511 项、后端 788 项及额外 14 项隔离检查通过。

Agent 确认闸门（v1.20）：平台工具 `request_confirmation(question, summary?)` 让
Agent 在耗时计算前停下来——发布 SSE `confirmation.requested`，前端在输入区上方
弹出「确认 / 取消」卡片；用户选择后 `POST /api/v1/conversations/{cid}/confirmations/{id}`
（body `{decision: "confirm"|"cancel"}`）唤醒等待中的运行：confirm 继续，
cancel 立即停止后续计算（Runtime 直接结束工具循环）；默认 600s 未选择按取消处理。
提示词要求分子计算流程为：结构卡片 → 代码卡片 → 说明拟用节点 → 请用户确认 →
确认后才真正执行计算。

步骤时间线（v1.21）：助手消息的「思考 / 命令执行」按序渲染为 Codex 风格连贯竖线
时间线——左侧一条竖线串联各步节点，每步一行（节点图标 + 标题 + 摘要 + chevron），
展开看思考全文 / 工具参数与结果；顶部汇总「已执行 N 条命令」。旧消息无 `steps`
时仍回退到 `ReasoningBlock`。

卡片收敛（v1.22）：同一分子结果被重复请求时，Runtime 在收束时做确定性收敛——
历史里已出现过的同签名 `molecule` 结构卡片不再重复贴；若新消息没有 `result`
卡片但正文引用了历史 run_id（如 `?run=lih_n5e2`），把该 run 的 `result` / `code`
卡片复制一份（新 artifact id）挂到新消息，保证「计算结果报告」始终在。

外壳界面（v1.23，LangSmith 风格）：默认浅色主题；左侧栏新增工作区选择 + 功能导航
（对话 / 分子画板 / 分子轨迹 / 积分与倍率 / 底部设置 + 用户行）；顶栏居中显示当前
页面标题；无激活会话时主区渲染引导页（Spark 徽标 +「你想从哪里开始？」+ 两张入口
卡片：开始新对话 / 打开分子画板）。浅色主题下主区纯白、侧栏浅灰。

常驻侧栏 + 单页主区（v1.24）：左侧导航新增「硬件拓扑」「任务 DAG」，并与
对话 / 分子画板 / 分子轨迹 / 积分与倍率 一起在所有页面常驻——点击左侧任一项，
右侧主区即切换为对应页面（不再有独立的右侧检查器列）。分子画板也嵌入主区，
左侧栏同样保留，可随时切换。顶栏不再重复放分子画板/设置/积分/轨迹快捷按钮；
设置页去掉了积分分区与「关闭设置」按钮（积分与倍率在左侧导航的独立页面，
管理员可在此调整倍率/充值）。积分页新增「积分消耗趋势」SVG 折线图（按账本累计）；
轨迹详情的标签页改为等宽铺满，主要页面容器加宽以减少右侧空白。
外壳进一步对齐 LangSmith（v1.27）：蓝色强调色（侧栏激活态/引导页/外壳主按钮）、
侧栏工作区网格图标与更窄侧栏、引导页左上「+ 新对话」按钮（引导态隐藏底部输入框）。
对话页（v1.28）：会话列表移到对话区右侧（ConversationPanel），左侧只保留竖排导航。
对话页布局（v1.41/v1.42）：消息列居中（`--chat-max-width: 900px`，对齐豆包等阅读列宽）；
对话引导页（v1.44）：空态只保留「进入新对话」「查看旧对话」两张卡（一行两列，去掉分子画板）；
对话内 artifact 卡片（v1.45）：`.message__artifacts` 两列 grid，一行两张卡
并排卡片等高（v1.46）：`align-items:stretch`，卡片纵向 flex、限高 460px 正文内滚动。
并排卡片铺满阅读列 + 3D 预览撑满空白（v1.47）：去掉 640 限宽（各约 420px），
卡片固定 460 高（v1.48）：一张收起时旁边展开的卡不再缩水（收起态按头部高度）。
单卡自适应（v1.49）：只有同排 ≥2 张卡才锁 460 高，单卡按内容高度；代码卡片 caption 独占一行占满整宽。
落单卡自适应（v1.50）：3 张卡时第 3 张落单占满整行（`:last-child:nth-child(odd)`）不锁 460 高。
caption 同排（v1.51）：代码卡 caption 与 PYTHON 徽标同一行（`flex:1 1 auto`），放不下才整句折到下一行。
用户气泡宽度（v1.52）：`max-width:78%` 移到 `.message__stack`，气泡本体 100%，短句不再被挤成两行。
侧栏（v1.53）：工作区名字右边是收纳按钮；设置+用户行贴到底部（nav flex:1）；条目内边距加宽；量子金融激活态用紫色区分。
折叠收边栏（v1.54）：折叠时 56px 图标 rail（隐藏文字、图标居中），不再整个消失。
收纳按钮（v1.55）：左侧工作区图标本身即收纳按钮（toggle）；grid-columns 过渡动画让收/展连贯。
用户菜单（v1.56）：左下角用户行点击弹出 邀请/主题/文档/帮助/退出登录；顶栏的用户名·退出、租户编号、已连接灯已删。
对话顶栏（v1.57）：对话区上方新增「全部 Agent / 会话标题 / 搜索 / 通知 / + 新对话」；会话面板加搜索框。
顶栏合并（v1.58）：原 chat-topbar 的全部 Agent/搜索/通知/+新对话并入 56px 顶栏同一行，不再两条。
顶栏按页（v1.59）：全部 Agent/搜索/通知/+新对话 只在对话页显示，其它页面隐藏。
量子金融子导航（v1.60）：进入量子金融页子卡片直接一直展开（不用再点第二下）。
全局搜索 + 通知（v1.61）：顶栏搜索打开命令面板（页面/会话过滤、键盘导航），通知弹层显示积分余额与最近变动；会话面板头部两个按钮删除。
布局调整（v1.62–v1.64）：会话收纳挪到顶栏图标组、工作区名=产品名（顶栏不再重复）、侧栏整列到顶与顶栏分开、删「全部 Agent」。
清理（v1.65–v1.67）：删顶栏 ☰ 与画板「把结构发给 Agent」条；修跨页进分子画板；量子金融子卡片无条件一直展开。
轨迹页清理（v1.69）：删「返回对话」与页头刷新按钮，刷新改为顶栏图标；按钮改胶囊样式。
轨迹页顶栏（v1.70）：清空旧记录 / 解读 / 删除此记录 也移到顶栏图标组。
顶栏图标风（v1.71）：统一线条 SVG + hover 气泡提示。
图标精简（v1.72–v1.74）：tooltip 只留动作名、轨迹「Agent 解读」、侧栏「对话」换气泡图标。
积分仪表盘 + 平台主页（v1.75）：积分页改为 KPI 卡片 + 趋势/分布/排行分析面板（面积↔柱状切换）；点击侧栏产品名进主页，主页是简洁功能入口卡片。
积分拆分 + 按钮统一（v1.76）：积分余额与积分消耗分开（余额块含倍率；消耗按「模型调用分析」面板：KPI + 消耗分布柱状/面积 + 消耗趋势/次数分布/次数排行）；所有主按钮统一 accent-cyan（不再把会话面板按钮改蓝）。
使用日志（v1.77）：积分页底部两列——左「使用日志」（账本表），右「计费项」定价表。
使用日志独立页（v1.78）：左侧导航新增「使用日志」→ 独立页面（搜索 + 类型筛选 + 记录数/累计消费/累计充值 + 账本表）；积分页恢复整宽定价表。
主页优化（v1.79）：删掉顶栏重复的「主页」，放大欢迎语并补功能引导；功能卡片改竖版磁贴，常规桌面 3 列、超宽屏 4 列、窄屏 2 列、手机 1 列。
主页落地（v1.80–v1.84）：欢迎区中性淡灰，功能入口为 App 风格按钮（仅图标+名称）；仅登录/注册后默认进主页，刷新恢复刷新前页面（双存储兜底），深链仍优先。
`.molecule-card__viewer` 随卡片等高拉伸（flex）。
（整体限宽 640px；单卡/落单占满整行；≤720px 退回单列）。
会话列表可收起（`conversationPanelOpen`），点「查看旧对话」重新打开。
内容卡片限宽 640px，分子 3D 预览 180px、结果/代码卡高度收紧；输入区放大为圆角卡片
（textarea 最低 64px，圆角边框 + 聚焦高亮）。
量子金融（v1.29）：左侧导航新增「量子金融」，主区用 iframe 嵌入量子金融平台。
浏览器不能直接加载内网地址的 iframe，故后端提供同源反向代理：`/quantumFinance/`
（页面与静态资源）和 `/janus/`（该平台 API）转发到 `QAP_QFINANCE_UPSTREAM`
（默认 `https://janusq.zju.edu.cn`），前端可用 `VITE_QFINANCE_URL` 覆盖 iframe 地址。
量子金融登录也并入本平台（v1.30）：`POST /api/v1/finance/session` 用当前平台登录用户
向后端换量子金融 JWT（首次自动在上游注册派生账号，账号映射存私有数据目录
`finance_sso_accounts.json`），前端写入同源 localStorage 的 `token` / `user-storage`，
iframe 打开即已登录，无需二次登录。
界面统一（v1.32）：去掉量子金融页自己的标题栏与「在新窗口打开」按钮（平台顶栏中央已有
页面标题）；同源注入样式隐藏量子金融自带顶栏，改由左侧导航「量子金融」下的子导航
（量子编程 / 金融编程 / 量子芯片 / 真机配置 / 生成测速 / 股票数据导入）切换子路由；「首页」并入「量子金融」主条目（点它即回 /home）；下拉箭头与条目一体（v1.43：
点一下进首页、再点一下展开子卡片，箭头在高亮块内）。
量子金融子页面适配（v1.38）：真机配置页根容器补 `min-height:100vh` 撑满 iframe；
量子芯片页的「芯片列表」改为横向滑块（一屏 4 张、共 2 页，左右箭头点一次翻一页、页码指示、滚动吸附），
筛选栏与芯片滑块通栏置顶、参数详情铺满下方，消除原来 8 张卡竖排造成的大片空白。

或构建后由后端同源托管：

```bash
npm run build
QAP_FRONTEND_DIR=../frontend/dist PYTHONPATH=src uvicorn qap.main:app
```

### 配置

一切配置集中于根目录 `config.toml`（外部凭据经环境变量名引用；管理页的
“仅写入”密钥只落 gitignored 的 `config.local.toml`，绝不入库、永不回显）。
部署级凭据统一放在 gitignored 的 `secrets/`：`*.env` 供模型与 logicalcloud
使用，SSH 私钥放在 `secrets/ssh/`；平台服务器与 A100/H100 的连接只引用该
目录中的文件。

租户 Key 同样不写入 `config.toml`：配置只保存 `api_key_env`，当前 `demo` /
`admin` 分别解析 `QAP_DEMO_API_KEY` / `QAP_ADMIN_API_KEY`，值由
`secrets/tenants.env` 提供；未设置时服务启动失败而不是回退到示例 Key。

服务器部署使用 `scripts/qap-start.sh`：脚本先清除继承的模型/云/节点租户
凭据变量，只设置 `QAP_SECRETS_DIR=$HOME/secrets`；API 与 worker 均在启动时
自行读取该目录下的 `*.env`，不读取 `~/.config/qap/qap.env` 等旁路文件。

```toml
[models.default]
provider = "openai"        # 或 "anthropic"
model = "glm-5.3"
base_url = "https://open.bigmodel.cn/api/coding/paas/v4"
api_key_env = "GLM_API_KEY"

[storage]
backend = "sqlite"          # 或 "memory"（开发/测试）
db_path = "data/qap.db"     # 相对路径按 config.toml 所在目录（仓库根）解析
```

> 注意：`db_path` 的相对路径锚定在 **config.toml 所在目录（仓库根）**，与积分账本
> `data/tenant_credits.json` 同级。无论从仓库根还是 `backend/` 启动，都会读写同一个库；
> 请勿在 `backend/data/` 下另放 `qap.db`（历史版本可能误建，需迁移合并）。

### GPU 计算节点

App 服务器没有 GPU 时，GPU 节点必须保持 `status = "offline"`，不能把 CPU
worker 的地址填给 GPU 节点，否则任务会“成功”但实际在 CPU 上执行。接入真实
GPU 主机需满足：

1. `nvidia-smi` 能列出 GPU，驱动与 CUDA 版本匹配；
2. 节点 Python 环境可导入 CuPy，且能看到 GPU：
   `python -c "import cupy as cp; print(cp.cuda.runtime.getDeviceCount())"`
   返回值应大于 0（CUDA 12 安装 `cupy-cuda12x`）；
3. 在 GPU 主机启动独立 worker；认证值只通过文件引用，不在命令行展开：
   `QAP_NODE_AUTH_USER_FILE=$HOME/secrets/gpu-node.user QAP_NODE_AUTH_TOKEN_FILE=$HOME/secrets/gpu-node.token PYTHONPATH=backend/src CUDA_VISIBLE_DEVICES=0 uvicorn qap.compute.node_worker:app --host 0.0.0.0 --port 8302`
   （第二张卡用另一个端口，如 8303，并设置 `CUDA_VISIBLE_DEVICES=1`）；
4. 在 `config.toml` 把对应节点的 `status` 改为 `online`，并设置
   `exec_url = "http://<GPU主机IP>:8302"`；不要复用 CPU 的 9002/8301；
5. 任务中必须使用配置里的真实节点 id（如 `gpu-a100-0`），不能用不存在的
   `gpu-node-0`。代码内还应显式打印 GPU 设备名；CuPy 不可用时必须失败，
   不能静默回退 CPU。
6. GPU 连接沿用最初部署方式：节点侧预先建立反向隧道/密钥链路，任务直接经
   worker HTTP 接口执行，不在网页中弹窗索取 GPU 账号或密码。若 worker 配置了
   访问密钥，密钥必须由部署侧注入平台配置；认证失败时任务明确报错，不改用
   网页账号密码。

当前部署：A100（`10.130.144.37`）的 worker 监听自身 `9011`，由 GPU 主机
主动建立反向隧道到平台 `127.0.0.1:9011`；平台侧节点 id 为 `gpu-a100-0`。
A100 的 worker 与隧道由 systemd user services
`qap-gpu-worker.service` / `qap-gpu-tunnel.service` 托管，已启用 linger，
断线或重启后会自动恢复；tunnel 已改为读取
`$HOME/secrets/ssh/qap-tunnel_ed25519`。H100（`10.130.144.39`）已可通过
`secrets/ssh/` 中的密钥进行纯密钥 SSH 登录，但客户机未暴露 NVIDIA PCI
设备，因此节点 `gpu-h100-0` 保持离线；GPU 直通完成后使用端口 9012。

同一台 A100 主机上的 CPU 节点 `cpu-a100-0` 使用**独立的 CPU worker**：节点上
`qap-cpu-worker.service`（`127.0.0.1:8301`，`Environment=CUDA_VISIBLE_DEVICES=`
使此 worker 看不到 GPU）经 `qap-cpu-tunnel.service`（`-R 127.0.0.1:9013:...`）
反向暴露到平台 `127.0.0.1:9013`，`exec_url=http://127.0.0.1:9013`（实测 256
逻辑核 / 756GB）。GPU 节点 `gpu-a100-0` 仍走 9011——**GPU 步走 GPU 端点、CPU
步走 CPU 端点，互不混用**；两个 worker 均由 systemd user service 托管（已
启用 linger，重启自恢复）。

真机 QPU 只使用 `https://cloud.logicalqubit.com`。主密钥从
`secrets/lqcloud.env` 的 `LQCLOUD_API_KEY` 自动加载；本地实测可拉取 5 台
active 真机（MQ02 / QZ01-surface_code / QZ01-repetition_code / AGate-100 /
QZ03），不再使用 simulated QPU。

显式指定 GPU/CPU 计算节点但没有 `exec_url`、节点离线或 id 不存在时，后端会
直接报错，不会再悄悄改投其它节点。

### 账户与数据隔离

- 首次访问网页显示登录/注册页；**以邮箱（email）+ 密码注册并登录**，注册成功后自动登录。
- 为保证账号可用性，注册/登录用标准邮箱格式校验（`local@domain.tld`，最长 254 字符）；
  **历史用户名账号无缝兼容**——不含 `@` 的旧账号仍可用用户名登录（其 `email` 字段为 `null`）。
  `POST /auth/register`、`POST /auth/login` 的请求体接受 `email` 或 `username`（优先 `email`）。
- **注册需真实邮箱验证码**：邮箱账号注册须先「发送验证码」并从**真实邮件**取 6 位码再提交
  （`POST /api/v1/auth/email/send-code` → 真实 SMTP 投递）；验证码绑定邮箱、10 分钟有效、
  60 秒重发冷却（429）、错 5 次作废（422），已存在邮箱 409。
- **登录无需验证码**：登录只需「邮箱 + 密码」（`POST /api/v1/auth/login`）；错误凭据统一 401。
- 密码仅以 PBKDF2-HMAC-SHA256 加盐散列保存，登录令牌只存 SHA-256 摘要；
  用户与令牌随 SQLite 持久化，重启不丢失。
- 浏览器登录令牌持久化到 `localStorage`（`qap.authToken`，用户资料缓存于
  `qap.authUser`）：**刷新页面、关闭再打开都保持登录**；旧 `sessionStorage`
  令牌自动迁移。刷新时先用缓存资料即时渲染已登录态，再异步 `GET /auth/me`
  校验——只有后端明确 **401**（令牌失效）才登出，网络抖动不登出。
- 每个注册用户映射到独立租户，会话、消息、任务与附件均按租户过滤；
  跨用户读取返回 404，而不是只在前端隐藏。
- 任务编号按用户独立递增：每个用户自己的第一个任务都是 `t-1`；全局
  `task.updated` 事件同样按租户过滤，不会把其他用户的任务推入当前页面。
- `DELETE /api/v1/tasks/{task_id}` 删除当前用户的一条已结束任务；
  `DELETE /api/v1/tasks` 清空当前用户全部已结束任务（运行中任务保留）。
  网页「任务 DAG」面板提供“清空历史任务”按钮；硬件节点的历史任务行也可
  逐条删除其所属任务，运行中的任务不可删除。
- `POST /api/v1/tasks/{task_id}/cancel` 停止 DAG 中运行中或等待中的任务；
  「任务 DAG」卡片提供“停止任务”按钮。平台会取消调度并通知计算节点根据
  execution id 终止实际子进程组；停止后的任务变为 `cancelled`，可再删除。
- `DELETE /api/v1/conversations/{conversation_id}` 删除整个会话，并级联删除
  其消息、任务 DAG、运行产物记录与附件；存在排队/运行中任务时返回 409。
  侧栏会话行的 `×` 提供同一操作。**只清空任务 DAG 不会删除聊天上下文**；
  要让 Agent 不再从旧回答引用已删除的任务，应删除整个会话。
- Agent 引用任何旧 `t-*` 任务前必须调用 `query_task_results` 核对任务名称
  与内容；任务已被删除时只能说明旧记录已清除，并重新执行。
- 认证端点：`POST /api/v1/auth/email/send-code`、`POST /api/v1/auth/register`、
  `POST /api/v1/auth/login`、`GET /api/v1/auth/me`、`POST /api/v1/auth/logout`。

### 用户数据存放（私密目录，不进代码仓库）

用户数据（SQLite 用户表/会话、积分账本、ChemFlow 运行记录、租户私有渠道与
节点配置、邮箱验证码 outbox）属于**私密存储**，默认落盘位置由环境变量
`QAP_DATA_DIR` 决定：

- 未设置 → `<config.toml 所在目录>/data`（开发默认，行为同历史版本）；
- 生产部署 → 指向应用目录之外的目录，例如 `~/qap-private-data`（`0700`），
  `scripts/qap-start.sh` 已默认如此并自动 `chmod 700`。

```bash
export QAP_DATA_DIR="$HOME/qap-private-data"
chmod 700 "$QAP_DATA_DIR"
```

配置里相对的落盘项（`[storage].db_path`、`[chemflow].output_dir`、
`[auth.email_verification].outbox_dir`）在设置数据根目录后会改挂到该目录下
（保留最后一段名字，如 `data/qap.db` → `<QAP_DATA_DIR>/qap.db`）。因此代码
目录 `/data` 里不会再有用户数据；备份/迁移只需打包 `QAP_DATA_DIR` 一个目录
（配合 `secrets/` 一起加密备份）。

### 管理员账户

- **管理员判定**：`config.toml [auth].admin_emails`（默认 `["admin@quantumagent.local"]`）
  白名单内的邮箱注册/登录后自动获得 `role = "admin"`；其余用户为普通 `user`。
- **创建管理员账户**：使用脚本（仅支持 SQLite 存储，邮箱必须在白名单内，已存在则拒绝覆盖）：
  `python scripts/create_admin_account.py --email admin@quantumagent.local --display-name 管理员`。
  脚本会在服务端配置的 SQLite 库中写入账号；可加 `--password '<明文>'` 指定固定密码（默认随机），
  便于与服务端已有凭据保持一致。
- **账号密码存放**：密码以 PBKDF2 散列入库；明文凭据另存于
  `${QAP_SECRETS_DIR:-../secrets}/qap-admin-account.txt`（仓库根上一级 `secrets/`，权限 0600、
  已 `.gitignore`，**不要提交或外泄**）。轮换密码请重新生成并覆盖该文件。
- **登录方式**：管理员账户与普通账户一致，仅用「邮箱 + 密码」登录，无需邮箱验证码。
- **注册邮箱验证码（SMTP）**：`config.toml [auth.email_verification]` 已配置
  `smtp_host=mail.agentsworkforyou.com`、`smtp_port=465`（SSL）、`smtp_username/smtp_from=qagent@aaswitch.com`；
  密码只经环境变量 `QAP_SMTP_PASSWORD` 注入（放在 `secrets/smtp.env`，已 gitignore），绝不写入配置或仓库。

### 渠道密钥与服务器/节点管理

- **我的 API Key（私有渠道，任意普通用户）**：设置页「我的 API Key（私有渠道）」可新增/编辑/删除
  **自己的**渠道（服务商预设一键填 GLM/OpenAI/DeepSeek/Qwen/Anthropic）。这些渠道**只属于当前用户**，
  按租户隔离——其他用户和官方管理员都看不到、也改不了；官方全局渠道仍可在模型下拉里使用（只读）。
  端点：`GET/PUT/DELETE /api/v1/me/models[/{ref}]`；持久化在 `data/tenant_model_channels.json`。
  内部引用命名空间 `user:<tenant>:<ref>`，与全局渠道互不冲突。
- **模型渠道（全局，管理员）**：设置页「提供商渠道」可新增/编辑/删除全局渠道，填入任意
  OpenAI/Anthropic 兼容服务商的 `base_url` 与 API Key（`api_key_inline` 只写入、永不回显；或登记
  环境变量名）。端点：`GET/PUT/DELETE /api/v1/admin/models[/{ref}]`；持久化在 `config.local.toml`。
- **服务器与计算节点**：设置页「服务器与计算节点」按**服务器（host）**归组展示 GPU/CPU 节点
  ——同一台机器（如 A100）的 GPU 与多个 CPU 节点收在同一服务器之下。管理员可新增/编辑/删除
  计算节点：`host`（服务器名）、`ssh_key`（`secrets/ssh` 下的**密钥文件名**，私钥由服务器侧
  放置，界面只记录文件名）、`exec_url`（SSH 反向隧道执行端点，留空则不参与代码分发）与规格
  （GPU 显存 / CPU 核数+内存）。端点：`GET/PUT/DELETE /api/v1/admin/hardware/nodes[/{id}]`；
  自定义节点持久化在 `data/custom_hardware_nodes.json`，启动时按 id 覆盖/追加；基底（config.toml）
  节点不可删除（只能覆盖编辑）。QPU 由 logicalcloud 云端实拉，不经此入口增删。
- **我的服务器/计算节点（私有节点，任意普通用户）**：设置页「我的服务器与计算节点」可新增/编辑/删除
  **自己的** GPU/CPU 节点（自带 `host` 服务器分组、`ssh_key` 密钥文件名、`exec_url` 执行端点、规格）。
  这些节点**只属于当前用户**，按租户隔离——其他用户与官方管理员都看不到、也改不了，只有所有者可被调度。
  端点：`GET/PUT/DELETE /api/v1/me/hardware/nodes[/{ref}]`；持久化在 `data/tenant_hardware_nodes.json`；
  内部节点 id 命名空间化 `user:<tenant>:<ref>`，分配器仅纳入「全局 + 本租户私有」节点。



### 积分计费（点数，模仿中转站按量计费）

平台内置积分（点数）计费系统，覆盖三类消费，余额不足时**准入拦截**（HTTP 402
`insufficient_credits`）。单价全部来自 `config.toml [billing]`，可配置。

```toml
[billing]
enabled = true
currency = "积分"
initial_balance = 1000.0          # 新租户初始积分
multiplier = 1.0                  # 全局积分使用倍率（admin 可随时调整；0 = 暂停扣费）
points_per_1k_tokens = 1.0        # 对话：每 1000 tokens 的积分
points_per_cpu_second = 0.02      # CPU 算力：每秒积分
points_per_gpu_second = 0.2       # GPU 算力：每秒积分
points_per_qpu_shot = 0.1         # 真机：每次采样(shot)积分（真机更贵）
min_qpu_charge = 50.0             # 真机每次运行底价（≥¥5，不管 shot 多少都收底价）
chars_per_token = 4.0             # token 估算口径（provider 无精确 usage 时）
```

- **对话计费**：每次 Agent 运行结束按 `(提示+补全字符数)/chars_per_token` 估算
  token 扣分（账目标注 `source=estimated`）。发消息前 `require_positive` 拦截零余额。
- **算力计费**：任务终态按各步骤汇总——`cpu`/`gpu` 节点按步骤墙钟 `duration_ms`，
  量子步按 `shots`。任务级账目 `kind=task` 内含逐步明细。
- **真机计费**：量子步 `max(shots × points_per_qpu_shot, min_qpu_charge)`——真机有
  最低消费（≈¥5），不论多少 shot 都按底价收；1 积分≈¥0.1。
- **自带资源不计费**：模型渠道用的是**用户自己的私有 API**（ref 形如 `user:<租户>:<ref>`）
  → 该次对话不扣积分；步骤落在**用户自己的私有计算节点**（`owner == 租户`）→ 该步不计算力
  积分。平台全局渠道、共享节点、真机（云端 QPU）仍照常计费。
- **使用倍率**：所有实际扣分 = 上述单价估算值 × 全局 `multiplier`（含真机底价）；
  管理员可在设置页随时调整（0 = 暂停扣费，1 = 原价，1.5 = 加价 50%）。改动先写入
  `config.local.toml [billing]` 持久化，再对运行时立即生效；下一笔对话/算力/真机
  消费即按新倍率结算。
- **账本**：每笔扣费/充值落一条账目（`chat|compute|task|qpu|topup`，含 `balance_after`），
  按租户倒序保留最近 300 条；余额独立记，持久化在 `data/tenant_credits.json`（原子落盘）。
- **端点**：`GET /api/v1/me/credits`（任意租户：余额+定价+账本）、
  `GET /api/v1/admin/credits`（admin：全部租户余额总览）、
  `POST /api/v1/admin/credits/{tenant_id}/topup`（admin：`{"amount": ...}` 充值）、
  `PUT /api/v1/admin/credits/multiplier`（admin：`{"multiplier": ...}` 随时调倍率，
  0–1000，立即生效并持久化）。
- **前端**：
  - 顶栏「积分」按钮 → 独立子页面「我的积分」（`CreditsPage`），**所有登录用户**都能打开，
    不依赖侧栏设置：显示**剩余积分**、**全局积分使用倍率**、**积分使用情况**（累计消费/
    累计充值 + 最近账本），以及按倍率折算后的各类生效单价；admin 额外可见租户总览/充值/
    调倍率。
  - 顶栏「设置」齿轮也可直接打开设置页（侧栏折叠、抽屉化时仍可达）；设置页「积分计费」
    分区复用同一 `CreditsSection`。

### 电路兼容与执行

- 提交与渲染前统一归一化：缺失操作 id 自动补齐、门名转大写、
  `theta` 转为 `params`、`CNOT/CX` 双 target 旧写法自动推断控制位。
- lqcloud 直构路径支持 H/X/Y/Z/S/SDG/T/TDG/I、RX/RY/RZ/P/U、CX/CY/CZ/
  SWAP、RZZ 与 MEASURE；U 使用 `params=[theta, phi, lambda]`，分多条
  MEASURE 时经典位递增，不互相覆盖。
- 线路格点加宽至 72px，长角度标签自动水平压缩在门框内；思考空窗期显示
  三点动画，畸形 SSE 错误不再出现 `undefined: undefined`。
- 不支持的未知门在云端提交前明确报错，不会静默产生错误结果。

### 抗噪线路优化（态保真度 ≥0.99）

真机误差几乎全部来自两比特门与退相干——门越多，能量偏得越离谱（H₂ 81 门实测
HF 态占比从理想的 98.7% 掉到 ~8%）。因此 VQE 导出时除「拟设本体」外，还会把
收敛态编译成两条**抗噪**线路，硬约束=**态保真度 ≥ 0.99**，在此前提下最小化
两比特门数（噪声主因），次要键为能量偏差 / 总门数 / 深度：

| 线路 | 语义 | 何时上真机 |
|---|---|---|
| `ansatz` | UCCSD 变分拟设本体（θ 为优化值） | 审计/对照 |
| `min` | 最小等价线路（保真度 1.0、两比特门最少） | 需要精确态时 |
| `lean` | 高压缩抗噪线路（保真度 ≥0.99、两比特门最少，默认） | 真机最可能测出数 |

- 后端 `POST /chemflow/qpu/jobs` 的 `circuit_source`（默认 `lean`）选择上真机的
  线路；三者制备同一个 VQE 收敛态，区别只在截断与门数，注记如实写明门数 /
  两比特门 / 深度 / 保真度 / 能量偏差（mHa）。
- 实测（A100 模拟、STO-3G）：H₂O CAS(2,3) 拟设 70 两比特门 → `lean`（sparse-top1）
  **0 两比特门 / 3 门**，保真度 0.9988（ΔE +1.6 mHa）；`min`（init-opt3）
  57 两比特门 / 148 门、保真度 1.0。H₂ 拟设 31 → `min` 11 两比特门（41 门）。
- 前端「VQE」标签页新增抗噪线路区块：展示 `lean` 线路图 + 全部候选线路指标表，
  「真机」标签页可选择 `lean / min / ansatz` 提交。
- **每条线路各自模拟采样**：VQE 导出后对 ansatz/min/lean **分别**做有限 shots 全能量采样
  （`vqe.sampling_variants`），各自给实测能量/标准误/HF 占比。电路等价（同态）时能量相同仅噪声
  不同；`lean` 若截断到主导行列式，则其实测能量≈HF、能量偏差如实放大（这才是该线路真能测出的数）。
  前端 VQE 页以「各线路采样对照表」并列出三条线路结果，切换线路芯片即高亮该线路自己的数值。
- `lean` 选择带**深度护栏**：仅当「两比特门 < min 且深度 ≤ 1.10×min」才选更稀疏的候选，
  否则回退 min（避免「两比特少 1 但总门数/深度暴涨」的伪优化）；`lean==min` 时均注明
  「已是抗噪下限」，前端仍对无独立 lean 的老记录用 min 兜底显示。

#### 批量重跑（增量幂等）

`scripts/run_demo_30_molecules.py` 默认**增量**：不清空旧记录，跳过已有成功记录
（`vqe.ok` 且含 `circuit_lean`）的分子，以及「同分子同活性空间 / 电路指纹相同」已有结果者；
`--force` 强制重跑、`--clear` 显式清空、`--only a,b` 只跑指定短名。当前种子租户 `demo`
已全量 28 分子（A100 GPU 模拟，活性空间 2e/n_orb 放大到 2–5）。

#### 轨迹与真机历史的可见性（按用户隔离）

「运行轨迹」页与「真机运行」标签**严格按账户隔离**：每个用户只看到自己跑过的
分子流水线 / 真机任务（落盘在 `data/chemflow/native/<tenant>/`、`data/chemflow/qpu/<tenant>/`，
接口层再按 `tenant_id` 过滤）。新账户打开时是空态，**不会**再复制共享示例数据
（历史版本曾把 `demo` 租户的示例记录复制给每个新账户，导致「所有人都看到同一批
别人的轨迹」，已移除）。示例数据只属于 `demo` 租户自身（演示 Key）。

## 仓库结构

```
├── config.toml          # 全局唯一配置入口
├── bundled_plugins/     # App 自带插件（ChemFlow 源码、提示词与运行时引导）
├── docs/                # 架构契约与设计系统
│   ├── ARCHITECTURE.md  # API/SSE/Artifact/插件/Provider 契约
│   ├── design.md        # 前端设计系统（色板/字体/布局/交互）
│   └── DEVELOPMENT.md   # 分支模型/worktree/测试纪律
├── backend/             # FastAPI + Python 3.11+
│   └── src/qap/
│       ├── agents/      # 运行时/插件/Provider（openai/anthropic）
│       ├── api/         # REST 路由 + SSE
│       ├── domain/      # 模型/校验/SQLite 持久化
│       ├── hardware/    # 注册表/分配器/lqcloud 适配/SABRE 编译
│       └── orchestrator/# DAG 校验/调度器/云端 runner/代码分发
├── frontend/            # React 18 + TS + Vite（无 UI 库/图表库）
│   └── src/
│       ├── components/  # chat/viz/layout/settings
│       ├── api/         # REST + SSE 客户端
│       ├── store/       # zustand
│       └── i18n/        # 中/英/日三语
└── AGENTS.md            # Agent 开发规范
```

## 测试

```bash
cd backend && pytest              # 722 tests
cd frontend && npm test           # 248 tests
```

## 生产部署

```bash
# 服务器上
~/qap-start.sh                    # 后端 0.0.0.0:9000 + 计算 worker :9002
```

## References

- [pi-agent-core](https://github.com/earendil-works/pi) — 统一 LLM API 设计参照
- [OpenAI Chat API](https://platform.openai.com/docs/api-reference/chat) / [Anthropic Messages API](https://docs.anthropic.com/en/api/messages-streaming)
- [FastAPI](https://fastapi.tiangolo.com/) / [SSE (MDN)](https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events)
- [logicalcloud](https://cloud.logicalqubit.com) — 真机 QPU 云平台
- [Qiskit](https://qiskit.org/documentation/apidoc/visualization.html) — 线路绘制惯例
