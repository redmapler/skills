# 详细工作流与排错

## 环境与依赖

- 脚本需要 Node.js 与 Google Chrome。Chrome 不在默认位置时设置环境变量 `CHROME_PATH`。
- `playwright-core` 按顺序查找：`playwright-core` → `playwright` → 环境变量 `PLAYWRIGHT_CORE_PATH` → `~/.workbuddy/binaries/node/versions/*/node_modules/@playwright/cli/node_modules/playwright-core`。都找不到时执行 `npm i -g playwright-core`。
- 所有路径都是动态解析的，没有写死的用户目录。

## 登录态

- 使用独立 persistent profile：优先 `工作区/.playwright-cli/zhihu-profile`；不存在时回退到 `~/.workbuddy/zhihu-auto-publish/zhihu-profile`（跨项目复用）。不要指向用户日常 Chrome 用户目录。
- `node scripts/zhihu_publisher.js check` 非交互检查，输出 `LOGIN=YES` 或 `LOGIN=NO（状态：signin/captcha/unknown）`；未登录退出码为 1，便于脚本分支。
- 页面状态判定顺序：先查验证码（frame URL 含 `unhuman/captcha/geetest` 或页面存在 `.Captcha`），再看 URL 是否 `signin/login`，再看是否存在标题输入框（已登录的编辑器），再看是否存在 `.Qrcode-qrcode / [class*="SignFlow"]`（注意知乎当前类名是 `Qrcode` 而非 `QRCode`）。
- `publish` 遇到 `signin` 会进入登录流程：截图二维码、轮询等待，离开登录页后再打开写作页确认真的进入编辑器才算成功；`captcha` 或 `unknown` 状态直接停止并截图，不会尝试登录。
- 二维码有效期很短；扫码失败就重新运行 login，不要对着过期二维码反复扫。等待时长用 `--login-timeout=秒` 调整（默认 900 秒）。
- 登录成功后把 storageState 保存到 profile 目录下的 `zhihu-state.json`（备份用，persistent profile 本身已保存 cookie）。
- 登录态是明文 cookie：工作区若是 git 仓库，必须把 `.playwright-cli/` 加入 `.gitignore`，脚本检测到未忽略会打印警告。

## 编辑器 DOM 选择器

在 `https://zhuanlan.zhihu.com/write` 上：

- 标题：`textarea[placeholder*="请输入标题"]`
- 正文：`[contenteditable="true"]`（Draft.js 编辑器）
- 封面：`input.UploadPicture-input`；上传成功的标志是出现 `img[alt="封面图"]`
- 发布按钮：文本恰为「发布」的 button（正则 `^\s*发布\s*$/`，不会匹配「发布设置」）。预检与点击使用同一个定位器（`.last()`），避免两者不一致
- 发布设置按钮：文本为「发布设置」，当前版本里面只有封面、专栏收录、定时发布，没有必填话题字段

## 正文排版

- 直接 `fill` 原始 Markdown 会让 `##`、`**` 原样显示，不可接受。
- 正确做法：把 Markdown 解析成块序列（标题/段落/列表/引用/代码块/图片），逐块构造 `ClipboardEvent('paste', { clipboardData: DataTransfer })` 粘贴到 contenteditable。文字块用 text/html + text/plain；图片块用 `dt.items.add(new File(...))` 文件粘贴。
- 内置转换器支持：h2–h4（正文里的 `#` 也会降为 h2）、有序/无序列表（含缩进续行）、引用、链接、图片、围栏代码块、分隔线、加粗/斜体/行内代码。HTML 特殊字符会被转义。不支持表格。
- 插图机制（实测确认，2026-11-28）：
  - 图片必须以「文件粘贴」方式插入（DataTransfer.items.add(File)），知乎会自动转存到自家图床（src 变为 `zhimg.com`/`zhihu.com`，中间态可能是 `blob:`）。
  - HTML 里带 `http://127.0.0.1`/外链 src 的 `<img>` 粘贴后知乎会尝试转存，取不到就显示「上传失败」红框占位；`data:` URI 内联图会被直接丢弃。所以只接受本地文件路径的 `![alt](相对路径)`。
  - 按块顺序粘贴（文字→图片→文字），图片精确落在光标处，位置稳定。
  - 每传一张图等待编辑器里出现足够数量的已加载图片（waitForFunction，60 秒超时），再继续下一块。
  - 预检图片白名单：`zhimg.com|zhihu.com` 或 `blob:https://`。
- 预检用正则 `^#{1,6}\s | \*\* | [text](url) | ^![ | ^> | ^1. | 反引号` 检测残留 Markdown；写作时避免表格和复杂嵌套。
- 「导入」按钮是把文件上传到直答知识库，不能用来把 Markdown 导入编辑器正文。
- 发布按钮在正文极短时保持 disabled（知乎自身限制），属正常现象；预检「正文 ≥500 字符」会先拦住这种情况。

## 预检项（任一失败即停止，不点发布）

- 标题与 Markdown 首个 `# 标题` 完全一致
- 正文无残留 Markdown
- 正文 ≥500 字符
- 传了封面时，`img[alt="封面图"]` 必须存在；封面文件不存在时在启动浏览器前就报错
- 正文含 `![alt](相对路径)` 插图时：编辑器图片数量 ≥ 标记数，且 src 已转存（`zhimg.com`/`zhihu.com`/`blob:`）；插图文件缺失在启动前就报错
- 存在文本为「发布」且未禁用的按钮

## 去 AI 味检查

- `node scripts/deai_check.js 文章.md [--strict]`：输出 0–100 评分与 PASS/WARN/FAIL。
- 词库三档：AI 高频词（赋能/抓手/闭环/底层逻辑…，权重 3）、套话句式（在当今…时代/综上所述/值得注意的是…，权重 2）、结构特征（三连排比、破折号插入语、段落长度过于均匀）。
- 正向信号加分：具体数字/百分比、第一人称亲历（我实测/我踩过）、具体日期。
- 每行同 tag 去重计 1 分，避免一句话多词命中刷分。
- FAIL（<55）退出码 1；`--strict` 时 WARN 也退出 1。流程上 FAIL 必须改写重查。
- 词库在 `scripts/deai_check.js` 顶部常量，可按平台反馈增删。

## 封面

- 图像生成模型产出的图右下角可能带水印；先裁成 16:9（1200×675）去掉。
- 不要让图像模型直接渲染中文，容易乱码。用 `scripts/render_cover.js` 把中文标题叠加到背景上。
- 模板用 Microsoft YaHei 字体；渲染时启动本地临时 HTTP 服务（只放行 `bg.png` 与 `cover-render.html`），避免浏览器拦截 `file:` 协议。
- 标题/副标题宽度超过 740px 时自动缩小字号（标题最小 44px，副标题最小 26px）。

## 发布与验证

- 默认 dry-run：填好内容、上传封面、预检、截图，但不点击发布。
- 加 `--yes` 才点击发布。点击后等待 URL 匹配 `/p/\d+`（最长 30 秒）。
- URL 匹配后脚本会新开页面重新打开文章，校验 H1 包含标题且正文长度 >500，输出 `VERIFY_OK` / `VERIFY_WARN`；`VERIFY_WARN` 时把截图给用户人工确认。
- URL 不匹配时输出 `发布状态需人工确认` 并以退出码 2 结束。
- 试填会在知乎创作中心留下草稿，交付时提醒用户可按需清理。
- 所有异常路径都会在 `finally` 中关闭浏览器，不会遗留 Chrome 进程。

## 边界

- 不调用知乎后端接口，全部通过浏览器界面操作。
- 遇到滑块、短信等验证时停止并通知用户，不尝试绕过。
- 发布不可逆；默认全自动模式下预检通过后自动发布，但预检必须通过。
- 知乎页面改版可能导致选择器失效；脚本会预检失败并停下，此时用截图和 DOM 重新定位，不要盲点。
