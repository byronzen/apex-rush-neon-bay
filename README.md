# 《极速破界：霓虹湾 / Apex Rush: Neon Bay》

> **3D 霓虹海岸街机飞车竞速游戏 · AI 游戏产品经理 3D 多模态工业化管线实战作品（v3.1.0 稳定版）**
>
> [![CI Verify](https://github.com/byronzen/apex-rush-neon-bay/actions/workflows/ci.yml/badge.svg)](https://github.com/byronzen/apex-rush-neon-bay/actions/workflows/ci.yml)
> [![Deploy Pages](https://github.com/byronzen/apex-rush-neon-bay/actions/workflows/deploy-pages.yml/badge.svg)](https://github.com/byronzen/apex-rush-neon-bay/actions/workflows/deploy-pages.yml)
> [![License: MIT](https://img.shields.io/badge/Code%20License-MIT-65E9D1.svg)](./LICENSE)

**作者 / AI 产品经理**：`byronzen` · **[个人作品集主页](https://github.com/byronzen)** · **[同系列作品 #1：《赤霄绘卷 / Crimson Scroll》](https://github.com/byronzen/crimson-scroll)**  
**在线即玩（桌面 & 移动端免安装，推荐开启声音体验双人实时中文解说）**：👉 **[https://byronzen.github.io/apex-rush-neon-bay/](https://byronzen.github.io/apex-rush-neon-bay/)**

---

## 项目简介

《极速破界：霓虹湾（Apex Rush: Neon Bay）》是一款跨桌面与移动端的 **3D 霓虹海岸街机飞车竞速游戏**，基于 **Vite 6 + TypeScript 5.8 + Three.js r174（WebGL2）+ Draco/KTX2 离线解码 + Web Audio API** 独立构思并与多模态 AI 管线协同打造。

玩家化身双主角 **林屿** 或 **苏飒**，在 **5,600 米闭合 3D 霓虹海岸大环线** 上迎战陆沉、阿野、陈小满三位车手，连续穿越六大主题赛段、触发高燃特技机位与陆水变形，在约 3 分钟黄金单局内体验零中断的爽快竞速：

- **S1 霓虹海湾起步 → S2 三连 Q 型过山车回环（`800–1700 m`）**：真 3D `(T, N, B)` 法向磁吸赛道，连穿两圈 360° 垂直大回环与 **真 180° 倒悬追尾机位**，第 3 圈 250° 顶出飞天切换低角度侧拍，拉出烈焰尾烟抛物线穿桥。
- **S3 跨海五连悬浮火圈隧道（`1700–2480 m`）**：5 座机械青铜炽焰巨环凌空列阵，155 m 抛物线连穿触发空喷火花、海面五环火光倒影、屏边火焰速度线与暖金灯笼接引桥落地喷。
- **S4 工业高精路障 × 五层电影级暴雨与 8-Step Look-Dev**：Blender 5.3 精密建模的巨锤龙门、熔岩陨石、双联喷火阵、重装激光塔与全息道具拱门；三层风斜雨幕、贴地水花微冠、后轮水雾、多尺度湿润沥青反光与 40 段 3D 分叉闪电全链路贯通（游戏中按 **`L`** 键可实时逐层检视 Step 1 → Step 8 渲染管线）。
- **S5 水翼港湾陆水无缝切换 → S6 雷暴跨海大桥终极冲刺**：入水瞬间自动展开双侧水翼化身海上快艇，跃出跳台直入闪电跨海大桥百米绝杀。
- **阿凯 × 小梨双人实时互怼中文解说（严格零字幕）**：7 名角色全独立 ElevenLabs `eleven_v4` 中文音色、26 组 / 52 条实录级互动对白实时响应回环/火圈/超车/格挡/雷暴/闲聊；角落 2D 动漫半身小窗配备实时 `AnalyserNode` 声浪柱与一键静音。
- **14.8 秒浅水镜面霓虹码头 · 三人三车合影颁奖**：前三名 78 骨车手（`Victory` / `Victory_2nd` / `Victory_3rd` 独立动作与独立名次感言）与三台定制超跑在浅水镜面码头列阵合影，伴随冷蓝庆典烟雾与暖橙烟花（第 4 名另有专属双人解说彩蛋）。

---

## 实机画面预览（v3.1.0 稳定版实拍）

| 车库整备 · 写实霓虹清漆超跑 | S2 三连 Q 型回环 · 真 180° 倒悬 | S2 飞天出口 · 侧拍烈焰穿桥 |
| :---: | :---: | :---: |
| ![车库林屿写实清漆超跑](docs/screenshots/01_garage_linyu.jpg) | ![S2 三连回环倒悬追尾](docs/screenshots/02_s2_inverted_loop.jpg) | ![S2 第3圈飞天烈焰穿桥](docs/screenshots/03_s2_sky_launch.jpg) |
| **S3 跨海五连火圈 · 空喷穿环** | **S4 工业路障 × 五层暴雨闪电** | **S5 陆水变形 · 水翼港湾滑行** |
| ![S3 跨海五连悬浮火圈](docs/screenshots/04_s3_fire_rings.jpg) | ![S4 暴雨工业高精路障](docs/screenshots/05_s4_storm_hazards.jpg) | ![S5 水翼港湾海上飞驰](docs/screenshots/06_s5_hydrofoil_water.jpg) |

| 桌面 1440×900 · 阿凯×小梨实时双人语音解说 | 桌面 1440×900 · 浅水镜面码头三人三车颁奖 |
| :---: | :---: |
| ![桌面双人实时语音解说](docs/screenshots/07_commentary_desktop.jpg) | ![浅水镜面码头三人合影颁奖](docs/screenshots/08_podium_harbor.jpg) |

---

## 操作键位与模式设计（支持键盘 + 触屏自适应）

车辆默认自动加速，**全员永不损毁、无维修过场打断、不扣除整体赛制时间**；撞击机关或受损招仅造成短减速/横推，完美漂移格挡可免疫减速并反赚氮气。车库与暂停菜单均可随时切换 **高画质（电影清漆/阴影/Bloom/SMAA）** 与 **低画质（移动 FXAA）**，高负载时支持自动降档保护；**自由试车**模式可在暂停菜单直达 6 大赛段与奇观检查点。

| 操作 | 键盘 | 触屏按钮 | 核心机制与策略定位 |
| :---: | :---: | :---: | :--- |
| **转向走位** | `A / D` 或 `← / →` | 左转 / 右转 | 休闲档含畅爽辅助走线与断桥对准；竞技档开放纯手动微操与更高极速 |
| **漂移 / 红光格挡** | `Shift` | 漂移键 | 过弯蓄氮气 + 出弯触发小喷；敌方红光锁定瞬间按漂移实现**偏转格挡**（免疫减速并回充氮气） |
| **起步喷 / 空喷 / 氮气** | `Space` | 喷射键 | 倒计时精准起步喷、火圈/跳台连续空喷与落地喷、满格氮气爆发加速与侧撞冲击 |
| **道具损招** | `Q` 或 `E` | 损招键 | 双向战术道具（干扰对手或开启护盾吸收侧向冲击） |
| **暂停 / 切画质** | `P` 或 `Esc` | 暂停键 | 随时切换高低画质档、开关解说语音、或自由试车跳转任意赛段 |
| **跳过颁奖过场** | `Space` / `Enter` | 跳过过场 | 开场 `1.2 s` 后可随时跳过 14.8 s 浅水码头颁奖进入结算 |
| **8-Step Look-Dev 检视** | `L` | — | 开发者/评审模式：赛中实时逐层切换渲染管线 Step 1（素模）→ Step 8（终极后期） |

---

## AI 游戏产品经理实战复盘（Case Study）

作为个人作品集的第二款代表作，本项目将此前 2.5D 动作游戏验证过的 **Playable-First 方法论** 延伸至复杂度高一个量级的 **3D WebGL2 实时竞速与电影级 Look-Dev 领域**，重点回答游戏团队最关心的四个落地命题：**前期怎么控风险**、**3D 多模态管线怎么做到资产合规与轻量化**、**怎么用工程化指标治理 3D 画质与帧率**、以及 **怎么用量化复盘打磨交付稳定性**。

### 1. 多版本演进路线：`M1 → V2.0 → V3.0.0 → v3.1.0 稳定版`

1. **前置决策与原型定版（阶段 0–1）**：三轮深度需求评审冻结核心体验边界；通过交互式双视口 UI 原型对比 3 套 HUD 方案，6 场景零死键实测后拍板 **「霓虹双翼驾驶舱」** 布局。
2. **M1 可玩骨架 → V2.0 电影级 8-Step 重建**：先跑通 60 Hz 确定性仿真内核与双档管线，经 308 项专业游戏审计定位差距后，全面引入 **解耦 8-Step 3D Look-Dev 契约**（素模 → 底色 → 纹理 → 着色 → 布光 → 雾效 → 暴雨 → 后期），并在游戏内保留 `L` 键逐层验真能力。
3. **V3.0.0 奇观与演出封顶**：升级 S2 三连 Q 型回环、S3 跨海五连火圈、15 套 Blender 5.3 精密模型套件、阿凯×小梨 52 条零字幕双人实时解说与 14.8 s 浅水镜面三人领奖台，通过宿主真 GPU 自动化实拍与三轨独立只读视觉盲审（`0 P0 / 0 P1`）。
4. **v3.1.0 稳定版专项攻坚（本次发布版）**：在不改动操控手感与既有资产包的前提下，专项攻克**双档写实霓虹画质**、**四车近身接触零穿模**、**五环落地后车镜头遮挡**与**暴雨高负载帧率波动**四大硬骨头。

### 2. 3D 多模态 AI 生产管线与 100% 资产合规门禁

全部 **201 项** 发行资产均登记于 [asset-license-manifest.json](./asset-license-manifest.json)，并由自动化门禁脚本 [tests/verify_manifest.py](./tests/verify_manifest.py) 在每次 CI 构建中校验二进制结构、压缩格式、显存上限与许可证覆盖率：

| 资产维度 | 工具与生产管线 | 工程优化与质量门禁 | 实际产出与预算占用 |
| :--- | :--- | :--- | :---: |
| **5 台定制超跑 + 5 名 78 骨车手** | Tripo v3.1 3D 生成 + 自动绑骨 → Blender 5.3 烘焙 4 套 NLA 动画（`Idle` / `Victory` / `Victory_2nd` / `Victory_3rd`）→ `gltf-transform` Draco + `toktx` KTX2 | 统一 11 项车辆挂点（四轮/双水翼/双排气/双头灯/护盾挂点）；2,020 次蒙皮姿态采样鞋底贴台误差 `< 0.000001 m` | 10 个英雄 GLB（单件 `1.07–1.41 MB`） |
| **15 套赛道奇观与工业机关套件** | Blender 5.3 `bpy` 纯代码程序化建模 + 顶点 `COLOR_0` AO + 5 张 NumPy 程序化 KTX2 PBR/VFX 共享图集 | 零外部杂乱模型依赖；全部 Draco 压缩（单件轻至 `8–19 KB`），经双机位 Cycles 视觉盲审 `0 P0` | 15 个套件 GLB + 5 张 KTX2 图集（`844 KB`） |
| **82 条 48 kHz 双格式音频库** | ElevenLabs `eleven_v4`（7 名角色独立中文音色，零复用）+ 本地程序化合成 BGM/SFX + BS.1770 响度母带（`-14 / -18 LUFS`，`-1 dBTP`） | 52 条双人互怼解说 + 15 条名次感言 + 15 条音乐/音效（MP3 + OGG 双格式）；真实 PCM 音量柱驱动，静音立即清队并复位音频闪避 | 164 个音频文件 + `sounds.json`（`9.87 MB`） |
| **2D 解说立绘 & 4 件赛道辅件** | AI 2D 角色生成（320×320 WebP）+ 4 件 [3dassets.dev](https://3dassets.dev) CC0 赛道障碍（Blender 规范化 + Draco） | 100% 许可证登记（`148` AI-generated + `49` 自研程序化 + `4` CC0），总包体与显存严守红线 | 合计 **201 项 / `24.21 MB`（≤ 25 MB）** · KTX2 显存 **`139.67 MiB`（≤ 160 MiB）** |

### 3. 关键产品迭代与量化工程验收闭环

| 暴露问题（来源） | 产品定位与工程决策 | 实测落地与验收证据 |
| :--- | :--- | :--- |
| 早期原型碰撞机关会触发车辆损毁、5 秒维修过场与 `-2:00` 扣时，严重打断心流 | 彻底砍除损毁与维修打断机制，改为非致命减速/横推 + `0.85 s` 连撞保护 + 护盾/漂移格挡免减速反赚氮气 | 60 Hz 仿真 20 种子门禁实测：休闲档与竞技档均 **20/20 完赛夺冠**、0 超时、0 断桥失锁 |
| 写实画质升级后，高速贴墙转向与连续追尾存在包围盒重叠穿模风险 | 新增独立接触解算模块 [src/sim/contact.ts](./src/sim/contact.ts)，按 5 车真实尺寸、侧倾、弯道与水翼动态分离，并同步车轮与车身插值时刻 | 12 场常规回放包围盒交叠 **`100,172 → 0`**；12 场持续满转向漂移 654,535 采样 **`0`** 交叠；车轮网格相交 **`4/36 → 0/36`**（最小横向余量 `72.7 mm`）；无接触 166,320 项逐值严等 |
| 普通比赛低档实拍暴露 S3 五环落地下坡段后车偶发遮挡镜头（最近仅 `1.04 m`） | 在 [src/render/CameraDirector.ts](./src/render/CameraDirector.ts) 将对手镜头避让延展至 `2,130 m` 下坡末端，遇阻时仅沿竖直方向平滑抬升，不改行车轨迹与视野角 | 24 种子 19,128 采样中镜头距对手 `< 2 m` 告警 **`254 → 0`**（最小距离 `1.05 m → 3.59 m`）；原事故输入 302 步逐值复原后近镜告警归零 |
| 暴雨四车高负载场景在 4× CPU 节流下存在首帧着色器卡顿与矩阵重复更新 | 跳过不可见角色骨骼更新、复用车体/车轮/静态赛道矩阵、在开赛与暂停时预热着色器并预绘首次喷射光效 | RTX 4090 宿主 Chrome 实测 S4 四车暴雨 4× CPU 限速：高档 `p95` **`16.7 → 8.6 ms`**（`82` draws / `207,617` tris），低档 `p95 = 16.7 ms`（`62` draws / `114,765` tris），赛中新增着色器编译/链接 **`14/7 → 0/0`**，浏览器检查 **`52/52 PASS`** |

> **测试边界透明说明**：上述 52 项浏览器检查、39 项 60 Hz 仿真与 4× CPU 节流压测均在桌面 GPU Chromium 及模拟移动视口（`844×390` / `390×844` / `360×800`）下全绿通过；实体 iOS Safari / Android Chrome 真机长时间热降频与外放听感、以及极端高负载下的偶发单帧尖峰留作后续真机实测项。

---

## 本地运行与自动化验证

### 环境要求
- Node.js 22.18+（原生支持 `--experimental-strip-types`）
- Python 3.10+（可选，仅运行 201 项资产完整性门禁 `npm run gate:assets` 时需要，零第三方依赖）

### 快速启动
```bash
npm install
npm run build
node scripts/play-local.mjs
```

Windows 用户也可直接双击根目录的 [启动试玩-极速霓虹湾.bat](./启动试玩-极速霓虹湾.bat)，脚本会自动检查依赖与生产包并在 `http://127.0.0.1:4178` 拉起本地离线预览服务。

### 质量门禁命令
```bash
npm run typecheck     # TypeScript 严格类型检查
npm run sim           # 39 项 60 Hz 确定性物理、接触防穿模、解说与颁奖仿真回归测试
npm run build         # Vite 生产构建（输出至 dist/，含相对路径与离线 WASM 解码器）
npm run verify        # 一键执行 typecheck + sim + build
npm run gate:assets   # 201 项发行资产、Draco GLB、KTX2 显存上限与 BS.1770 音频门禁
npm run self-test     # 本地 HTTP 服务器子路径加载、MIME 与目录边界安全自检
```

---

## 技术栈与目录结构

- **3D 引擎与后处理**：TypeScript 5.8 · Vite 6 · Three.js r174（WebGL2、`EffectComposer`、`UnrealBloomPass`、`SMAAPass` / FXAA、Draco & BasisU/KTX2 离线 WASM 解码器）
- **音频引擎**：Web Audio API（`BGM / Engine / SFX / Voice` 独立闪避混音、`AnalyserNode` 实时声浪驱动、48 kHz BS.1770 MP3+OGG 双格式）
- **核心目录**：
  - `src/sim/`：60 Hz 确定性竞速内核（`raceSim.ts`、`track.ts`、`coaster.ts`、`contact.ts`、`podium.ts`、`storage.ts`、`types.ts`）
  - `src/render/`：双档 3D 渲染管线（`RenderPipeline.ts`、`AssetManager.ts`、`CameraDirector.ts`、`TrackWorld.ts`、`VehicleActor.ts`、`RacerActor.ts`、`framePace.ts`）
  - `src/render/world/`：8-Step Look-Dev 模块化世界构建（`Atmosphere.ts`、`Deck.ts`、`Mechanisms.ts`、`PodiumHarbor.ts`、`Scenery.ts`、`materials.ts`、`effectsMaterials.ts`、`lookdev.ts`、`geometry.ts`）
  - `src/audio/`：`AudioEngine.ts` 与 `CommentaryDirector.ts`（双人解说调度、防复读与高优抢占）
  - `src/ui/`：`HudController.ts` 与 `Overlays.ts`（霓虹双翼驾驶舱、车库整备与触屏手势）
  - `tests/`：`sim.test.ts`（39 项确定性仿真）、`verify_manifest.py`（201 项资产门禁）、`capture.mjs`（宿主 GPU 实拍压测套件）

---

## 开源协议与 AI / CC0 资产合规说明

- **源代码**：采用 [MIT License](./LICENSE) 开源，欢迎学习、交流与二次开发。
- **发行资产合规（`public/assets/`）**：全量 201 项资产清单、来源与授权类型均记录于 [asset-license-manifest.json](./asset-license-manifest.json)：
  - **4 件 CC0 赛道辅件**（`prop_barrier_panel`、`prop_cone`、`prop_container`、`prop_tyre_wall`）源自 [3dassets.dev](https://3dassets.dev)，遵循 CC0 公共领域许可；
  - **49 项程序化资产**（15 套 Blender 5.3 `bpy` 精模套件、5 张 NumPy KTX2 图集及程序化音频母带）由本项目作者 `byronzen` 程序化制作；
  - **148 项 AI 辅助生成资产**（Tripo 3D 英雄超跑与车手基础网格、ElevenLabs 角色语音、2D 解说立绘）由作者 `byronzen` 编排生成、绑定动画、后处理压制并质检整合，**仅供个人作品集展示、试玩体验与非商业学习交流**，未经许可请勿用于商业分发。
- 详细 V3.0 发行与冻结记录另见 [RELEASE_NOTES_V3.md](./RELEASE_NOTES_V3.md)。
