# 叙忆（Narramem）安装与卸载教程

[返回主页](../README.md) · [写卡教程](CARD_AUTHORING_GUIDE.md)

> **先说清楚一件事**：SillyTavern 页面里的「输入扩展程序的 Git URL 以安装」弹窗**只能安装纯前端脚本**，不支持自动安装后端 `Server Plugin`（`plugins/`）。你把本仓库地址贴进那个弹窗可以装上前端启动面板（不会报错），但要让整套叙忆引擎运转起来，请按下面三步在终端运行一次安装脚本并**强制重启酒馆**。

---

## 一、准备工作

1. **Node.js 20+**（与 SillyTavern 运行环境一致）
2. **pnpm**（如果还没装，终端运行一次 `npm install -g pnpm`）
3. 找到你本机 **SillyTavern 的根目录路径**（该目录下应能看到 `server.js` 与 `src/server-main.js`）

---

## 二、下载、构建并一键安装

在任意空目录打开终端（Windows 用 PowerShell / CMD，macOS / Linux 用 Terminal），依次执行：

```bash
git clone https://github.com/sanmingyue/sanmingyue-narramem.git
cd sanmingyue-narramem
pnpm install
pnpm build:all
node scripts/install.mjs --st-dir "你的SillyTavern完整路径"
```

Windows 示例：
```bash
node scripts/install.mjs --st-dir "D:\SillyTavern"
```

> 默认安装会直接启用叙忆入口（装完重启即可直接用）；如果你只想挂成平行插件、保留原版首页，在命令末尾加 `--no-takeover` 即可。

安装脚本会自动完成：
- 安装自包含后端插件到 `plugins/narramem`（含内置写卡 Skill 与默认封面）
- 安装轻量启动扩展到 `public/scripts/extensions/third-party/narramem-launcher`
- 备份 `config.yaml` 并自动开启 `enableServerPlugins: true`
- 备份原 `src/server-main.js`（记录 SHA-256）并启用可逆入口接管

---

## 三、强制重启并开始使用

1. **必须关闭并重新启动 SillyTavern**（Server Plugin 与入口接管都需要重启生效）；
2. 重启后打开酒馆网址，即直接进入 **叙忆** 界面；
   - 想切回原版 SillyTavern：点左下角 **「原版酒馆」**，或直接访问 `/classic`、`/?native=1`；
   - 在原版酒馆里：点顶栏 **「叙忆」** 或扩展面板里的 **「进入叙忆界面」** 即可切回。
3. 首次进入可在 **「设置」** 检查 API 渠道（默认可直接读取酒馆已配好的渠道），在 **「预设」** 选用内置默认预设或切换为你自己的酒馆预设。

---

## 四、关闭接管与安全卸载

- **仅关闭默认首页接管**（还原 `src/server-main.js`，保留插件与全部数据，需重启生效）：
  ```bash
  node scripts/restore.mjs --st-dir "你的SillyTavern完整路径"
  ```
- **完整卸载插件并逐字节还原 SillyTavern**（默认保留你的所有存档与世界书 `data/<user>/narramem/`，需重启生效）：
  ```bash
  node scripts/uninstall.mjs --st-dir "你的SillyTavern完整路径"
  ```
