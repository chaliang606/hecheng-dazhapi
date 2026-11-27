# 合成大扎啤

[![Tests](https://github.com/chaliang606/hecheng-dazhapi/actions/workflows/test.yml/badge.svg)](https://github.com/chaliang606/hecheng-dazhapi/actions/workflows/test.yml)
[![Code License: MIT](https://img.shields.io/badge/code%20license-MIT-blue.svg)](LICENSE)

纯 HTML、CSS、JavaScript 的合成小游戏。使用 11 张自定义角色贴图，物理引擎与规则独立于界面，游戏运行不依赖第三方库或在线接口。

在线游玩：<https://game.chaliang.xyz/>。已部署到腾讯云 EdgeOne Makers 并绑定自有子域名，手机无需连接电脑所在网络，电脑也无需保持运行。

源码：<https://github.com/chaliang606/hecheng-dazhapi> · [问题反馈](https://github.com/chaliang606/hecheng-dazhapi/issues)

![游戏预览](docs/preview.png)

## 开始游戏

双击 `index.html` 即可游玩；也可用 Node.js 22 或更高版本启动本地服务，无需 `npm install`：

```bash
git clone https://github.com/chaliang606/hecheng-dazhapi.git
cd hecheng-dazhapi
npm start
```

打开终端显示的地址，默认是 <http://127.0.0.1:8080/>。端口被占用时用 `npm start -- 8081`，按 `Ctrl+C` 停止。服务器仅监听本机地址。

全部脚本和贴图都保存在项目内，本地文件模式可离线游玩；使用本机 HTTP 服务时也不需要外网连接，只需保持服务运行。运行时不会再读取桌面的原始图片目录。

## 操作与规则

| 操作 | 方法 |
| --- | --- |
| 鼠标 | 移动瞄准，左键投放 |
| 触屏 | 按住拖动瞄准，松手投放 |
| 键盘瞄准 | `←` / `→` 或 `A` / `D` |
| 键盘投放 | `Space`、`Enter` 或 `↓` |
| 暂停 / 继续 | 暂停按钮或 `P` |
| 重新开始 | 重开按钮或 `R` |
| 关闭排行榜 | 关闭按钮、点击遮罩或 `Esc` |

相同等级的角色接触后合成为高一级。当前角色显示在准星处，面板显示下一个；当前角色变淡表示投放仍在冷却中。

合成链共 11 级：蚁人 → 小浣熊 → MJ → 小丑 → 古一 → 美队 → 钢铁侠 → 雷神 → 绿巨人 → 灭霸 → 大专。每次合成按等级得到三角数分数，两个终极角色相撞后消失，获得 500 分与一枚复活币。每累计 2000 分也会获得一枚复活币。

同一只已落地的角色卡在警戒线上方、速度低于 140 px/s，累计超过 1.5 秒才判负。高速经过或回到线下时，计时以两倍速度减少。有复活币时可清除顶部角色继续玩，也可放弃并结算。

打开排行榜时游戏自动暂停，关闭后按原有状态继续。切换到后台后自动暂停，返回时手动继续，避免回来前棋盘已经发生变化。结束后 `Space` / `Enter` 不会误开下一局。

## 本地成绩

排行榜、昵称、最高分和静音设置使用当前浏览器的 `localStorage`。榜单最多保留 50 条成绩，界面展示前 20 名，0 分不记录。这里是本机排行榜，不会向其他玩家或服务器提交数据。

存储被浏览器禁用或写入失败时，本次页面仍可游玩，榜单会提示成绩没有持久保存。清除浏览器数据或使用不同浏览器、不同站点地址，会影响记录的可见性；本地文件模式与 HTTP 服务也可能使用不同的存储空间。

## 目录

| 文件 | 作用 |
| --- | --- |
| `index.html` / `style.css` | 页面结构、响应式布局与弹窗 |
| `js/core/fruits.js` | 等级、外形与分数表 |
| `js/core/physics.js` | 位置约束物理、碰撞与休眠 |
| `js/core/engine.js` | 投放、合成、判负、复活与事件 |
| `js/ui/main.js` | 渲染、输入、固定步长循环与界面状态 |
| `js/ui/sprites.js` | 角色贴图加载与精灵缓存 |
| `js/ui/audio.js` | WebAudio 合成音效 |
| `js/ui/leaderboard.js` | 本地榜单、昵称与存储容错 |
| `assets/characters/` | 项目内的 11 张角色 WebP 贴图 |
| `tools/prepare-characters.py` | 角色素材预处理与碰撞小圆生成 |
| `tools/serve.js` | Node 内置模块实现的本地静态服务 |
| `tests/` | 核心回归、榜单、浏览器验证、变异测试与压测 |

核心层可直接在 Node 中运行。界面每次更新调用引擎，再通过 `drainEvents()` 取得投放、合成、清场等事件，负责绘制和音效；调试入口是 `window.__GAME__`。

## 角色贴图

项目所用角色图片处理后按等级保存在 `assets/characters/`，例如 `01-antman.webp`。每张使用 512×512 透明画布，主体最长边占画布的 92%，保留原图比例；JPEG 的边缘黑底会被去除。碰撞小圆按处理后图片的透明度轮廓生成，让角色的显示外形与碰撞尽量贴合。

`js/ui/sprites.js` 加载并解码这些图片，再缓存供棋盘、下一个预览和合成表复用。加载失败时使用中性角色占位图，游戏仍可继续。更换原始素材后，使用 `tools/prepare-characters.py` 重新生成贴图和碰撞数据；素材处理属于开发步骤，游戏运行时不需要 Python。

素材处理需要 Python 3.10+、Pillow 和 NumPy：

```bash
python -m pip install -r tools/requirements.txt
python tools/prepare-characters.py path/to/source-art --preview work/characters-preview.jpg
```

源图文件名对应关系见脚本中的 `TIERS`。脚本会重新生成角色 WebP 和 `js/core/fruits.js`。请使用具有相应授权的源图；现有第三方角色图片不包含在 MIT 代码许可中，详见 [第三方素材说明](THIRD_PARTY_NOTICES.md)。

## 验证

```powershell
npm test               # 核心规则 / 物理与榜单回归
npm run test:e2e       # 真实浏览器交互及响应式布局
npm run test:mutation  # 将关键逻辑改坏，确认核心测试能捕获
npm run bench         # 整局与静置场景的逻辑耗时
```

浏览器测试需要本机 Edge 或 Chrome，找不到时会明确输出“跳过”。也可先设置 `BROWSER_EXE` 指向 Chromium 系浏览器的可执行文件。测试使用临时浏览器配置，不读取日常浏览器数据；截图默认随测试清理，设置 `KEEP_SHOTS=1` 后会打印保留目录。

压测只统计逻辑更新，不能代表真实设备的渲染帧率。测试和启动脚本均只使用 Node.js 内置模块。

GitHub Actions 会在推送和 Pull Request 时，使用 Node.js 22 和 24 自动执行源码语法检查及核心、榜单测试。

## 部署

这是一个静态网站。将 `index.html`、`style.css`、`js/` 和 `assets/` 上传到静态托管平台即可；不需要部署 Node 服务或上传 `tests/`、`tools/`。`npm start` 的本地服务器仅用于开发。

## 许可与参考

本仓库的源码与文档采用 [MIT License](LICENSE)。角色贴图和包含这些贴图的预览截图具有单独的许可范围，参见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

合成玩法和物理实现思路参考了 [yhsome/BigNaiWa](https://github.com/yhsome/BigNaiWa)。该参考项目及其素材不属于本仓库的 MIT 授权范围。
