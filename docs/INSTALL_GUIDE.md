# 叙忆（Narramem）安装、更新与卸载教程

[返回主页](../README.md) · [模块使用教程](USER_GUIDE.md) · [写卡教程](CARD_AUTHORING_GUIDE.md)

---

## 安装前必看（2 件事）

1. **为什么不能只在酒馆「安装扩展」弹窗里粘贴链接？**
   SillyTavern 界面里的「输入扩展程序的 Git URL 以安装」只能安装纯前端脚本，**不会安装后端 `Server Plugin`（`plugins/` 目录）**，也无法自动开启 `config.yaml` 的插件开关。把仓库地址贴进那个弹窗可以装上前端入口面板（不会报错），但必须按下面 2 行命令装上后端插件才能启用完整引擎。
2. **安装完成后必须重启 SillyTavern**
   叙忆默认开启可逆入口接管，安装完重启酒馆后直接进入叙忆界面；随时可通过左下角「原版酒馆」或 `/classic` 切回原版。

---

## 一、环境要求

- **SillyTavern**：v1.18.0 / v1.19.0 及以上（建议先确认你的酒馆能正常启动）
- **Node.js**：v20 及以上（酒馆本身已自带环境，无需额外装 `pnpm` 或编译）
- **Git**：用于拉取预构建插件包（检查命令：`git --version`）

> 如何确认 SillyTavern 根目录？
> 打开你的酒馆文件夹，里面直接能看到 **`server.js`**、**`config.yaml`** 和 **`src/server-main.js`** 的那一层，就是根目录（例如 Windows 的 `D:\SillyTavern`，或 Termux 的 `~/SillyTavern`）。

---

## 二、两步极速安装（推荐，免编译、自动获取最新版）

本仓库通过 GitHub Actions 自动维护 `dist-plugin` 预构建分支——每次主分支更新都会自动构建并推送最新成品，**玩家无需装 `pnpm`、无需本地编译，Windows / macOS / Linux / 安卓 Termux 均只需执行两行命令**：

### Windows（PowerShell / CMD）
进入你的 SillyTavern 根目录（例如 `cd /d D:\SillyTavern`），依次执行：

```bash
git clone -b dist-plugin --depth 1 https://github.com/sanmingyue/sanmingyue-narramem.git plugins/narramem
node plugins/narramem/install.mjs
```

### macOS / Linux / 安卓 Termux
进入你的 SillyTavern 根目录（例如 `cd ~/SillyTavern`），依次执行：

```bash
git clone -b dist-plugin --depth 1 https://github.com/sanmingyue/sanmingyue-narramem.git plugins/narramem
node plugins/narramem/install.mjs
```

> **说明**：
> - 默认会直接启用叙忆作为默认首页；如果你只想作为平行插件安装、保留原版酒馆首页，在第二行末尾加 `--no-takeover` 即可（`node plugins/narramem/install.mjs --no-takeover`）。
> - 安装脚本会自动完成 4 件事（全部带备份）：部署前端入口扩展 `narramem-launcher`、备份并开启 `config.yaml` 的 `enableServerPlugins: true`、记录 SHA-256 备份 `src/server-main.js`、写入可逆首页接管。

### 安装完最后一步：重启 SillyTavern
1. **彻底关闭正在运行的 SillyTavern 终端窗口**（Termux 里按 `Ctrl + C` 停掉原进程）；
2. 重新启动 SillyTavern（如 `Start.bat` 或 `node server.js`）；
3. 浏览器打开酒馆地址（如 `http://127.0.0.1:8000`），即直接进入 **叙忆** 界面。

---

## 三、后续如何更新（无需卸载重装）

作者推送新版本到 GitHub 后，GitHub Actions 会自动刷新 `dist-plugin` 分支。玩家后续更新**不需要卸载、不需要重装、不会覆盖任何存档/角色卡/预设**，支持 3 种方式任选其一：

1. **方式 A：叙忆内置「一键更新」（最省心）**
   - 叙忆每次打开会在后台静默检测新版本；有新版时左侧「设置」旁会出现 **「有更新」** 徽标；
   - 进入 **「设置 → 版本与在线更新」**，点 **「一键更新」** 即可原地同步后端插件与前端界面，完成后**重启 SillyTavern** 即生效。
2. **方式 B：SillyTavern 启动自动拉取（全自动）**
   - 在酒馆根目录 `config.yaml` 中确认开启：
     ```yaml
     enableServerPlugins: true
     enableServerPluginsAutoUpdate: true
     ```
   - 由于 `plugins/narramem` 是直接从 `dist-plugin` 分支克隆的，开启后每次重启酒馆会自动 `git pull` 拉取最新成品。
3. **方式 C：手动终端拉取**
   ```bash
   cd "你的SillyTavern根目录/plugins/narramem"
   git pull
   ```
   然后重启 SillyTavern 即可。

---

## 四、首次启动后 30 秒快速配置

1. **检查 API 渠道**：点左下角 **「设置」→「API 连接」**
   - 自动识别你在 SillyTavern 里配好的连接配置（Connection Profiles）；
   - 也可以新增自定义 OpenAI 兼容接口（填好 Base URL、模型、API Key）。
2. **选择预设**：点左侧 **「预设」**
   - 开箱自带一份默认 Agent 预设；
   - 列表里同时列出了你 SillyTavern `OpenAI Settings/` 里的全部已有预设，点选即可切换并逐条开关条目。
3. **开始玩或导卡**：点左侧 **「角色卡」**
   - 直接读取酒馆原卡库里的角色卡，也可点右上角 **「导入 PNG 角色卡」** 或进 **「角色卡工坊」** 新建。

---

## 五、切回原版与安全卸载

- **临时切回原版酒馆**：点左下角 **「原版酒馆」**，或直接访问 `/classic`、`/?native=1`；在原版里点顶栏 **「叙忆」** 或扩展面板里的 **「进入叙忆界面」** 即可回来。
- **仅关闭默认入口接管（保留插件与数据）**：
  ```bash
  node plugins/narramem/restore.mjs
  ```
- **彻底卸载叙忆并逐字节还原 SillyTavern**：
  ```bash
  node plugins/narramem/uninstall.mjs
  ```
  卸载脚本会校验并逐字节还原 `src/server-main.js`，清理 `plugins/narramem` 与前端启动扩展，同时**默认完整保留你的所有存档与世界书（`data/<user>/narramem/`）**。执行后重启酒馆即可。

---

## 六、开发者从源码构建（可选）

仅二次开发或自行修改源码时需要（需 Node.js 20+ 与 pnpm 9+）：

```bash
git clone https://github.com/sanmingyue/sanmingyue-narramem.git
cd sanmingyue-narramem
pnpm install
pnpm build:all
node scripts/install.mjs --st-dir "/path/to/SillyTavern"
```

---

## 七、常见问题排查

| 现象 | 原因与解决办法 |
|---|---|
| 打开 `/api/plugins/narramem/app/` 显示 404 Not found | 旧的 SillyTavern 进程还没关闭重启；彻底关掉原终端/后台进程再重新启动即可。 |
| 提示「不是有效的 SillyTavern 目录」 | 确认当前目录（或 `--st-dir`）包含 `src/server-main.js`，路径含空格请用英文双引号包起来。 |
| 从酒馆「安装扩展」弹窗装完后提示未检测到后端插件 | 弹窗只装前端启动器，按本文「第二步」两行命令装上后端插件并重启酒馆即可。 |
| 手机 Termux 装完后想在手机浏览器打开 | Termux 启动 `node server.js` 后，手机浏览器直接访问 `http://127.0.0.1:8000` 即可，叙忆已内置手机端适配。 |
| 升级 SillyTavern 本体时 git 提示 `src/server-main.js` 有改动 | 升级 ST 前先跑一次 `node plugins/narramem/restore.mjs` 还原原件，升级完 ST 再跑一次 `node plugins/narramem/install.mjs` 即可。 |
