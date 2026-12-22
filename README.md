# 轻便签 · LightMemo

基于飞书开放平台多维表格的轻量三端便签（Windows / iOS / Android），免服务器、事件触发同步、点开即记。

- **云端底座**：飞书个人版多维表格，国内直连，勾掉沉底，一键清理后归档留底。
- **省电同步**：默认关闭后台定时轮询，仅在唤起、聚焦或操作时同步，不耗待机续航。
- **三端形态**：Windows 独立 `.exe`、iPhone Scriptable 小组件、Android 桌面原地勾选 APK。

## 系统架构

![系统架构](docs/architecture.svg)

---

## 三端特性一览

| 特性 | Windows (`windows/`) | iPhone (`ios/`) | Android 手机 / 平板 (`android/`) |
| :--- | :--- | :--- | :--- |
| **实现形态** | Python + PyWebView（可打包独立 `轻便签.exe`） | Scriptable 桌面小组件 + 内置 WebView | 原生 Kotlin APK（GitHub Actions 免费云端编译） |
| **桌面小组件** | 贴桌面模式（`Win+D` 不消失）↔ 悬浮置顶 | 小 / 中 / 大号 SF Symbols 渐变小组件 | 2×2 ~ 4×4 自由拉伸，**支持桌面原地直接勾选** |
| **快速录入** | 全局快捷键 `Alt+Q` 秒唤起，回车写入 | 点小组件 `+` 秒弹原生输入 / 快捷指令背面轻点 | 点小组件 `+` 弹出透明底部悬浮输入窗 |
| **外观与交互** | 5 套情景颜色、20%~100% 不透明度、8 方向缩放、边缘防越界、默认大小自由选 | 自动跟随 iOS 深浅色、0ms 缓存秒开、底部拇指输入栏 | 自动跟随系统深浅色、平板宽屏居中、支持粘贴 `config.json` 一键导入 |
| **后台同步与省电** | 默认 `0`（纯事件触发：启动 / `Alt+Q` / 聚焦 / 鼠标移入，8s 防抖） | 0 后台常驻（系统按电量调度 + 打开即同步） | `updatePeriodMillis=0`（待机 0 后台唤醒、0 耗电） |

---

## 第一步：5 分钟配置飞书多维表格（一次性）

### 1. 新建极简多维表格
1. 在飞书云文档中点击「新建 → **多维表格**」（紫色图标，注意不是绿色电子表格），命名为 `轻便签`。
2. 保留并整理为以下 **4 个字段**（字段名保持一致）：

| 字段名称 | 字段类型 | 设置说明 |
| :--- | :--- | :--- |
| `待办内容` | 文本 | 第一列（索引列）改名为 `待办内容` |
| `状态` | 单选 | 添加 3 个选项：`待办`、`已完成`、`已归档` |
| `置顶` | 复选框 | 默认未勾选 |
| `创建时间` | 创建时间 | 自动记录创建时间 |

> **提示**：多维表格无论建在「云盘」（`/base/...` 链接）还是「知识库」（`/wiki/...` 链接）里都可以，三端均支持直接粘贴完整链接自动解析。

### 2. 创建飞书自建应用并授权
1. 登录 [飞书开放平台](https://open.feishu.cn/app)（个人组织完全免费）。
2. 点击「**创建企业自建应用**」，名称填 `轻便签`。
3. 在左侧「**凭证与基础信息**」记录 **`App ID`** 和 **`App Secret`**。
4. 在左侧「**权限管理**」搜索并开通以下 2 个权限：
   - `bitable:app`（查看、评论、编辑和管理多维表格）
   - `wiki:wiki:readonly`（查看知识库——当多维表格建在知识库 `/wiki/` 下时用于自动解析 `app_token`）
5. 在左侧「**版本管理与发布**」创建版本（如 `1.0.0`）并点击**申请线上发布**（个人组织自动通过秒生效）。
6. 回到第 1 步建好的《轻便签》多维表格页面 → 点击右上角 `...` →「**更多 → 添加文档应用**」→ 搜索并添加 `轻便签`，权限选择「**可管理**」或「**可编辑**」。

---

## 第二步：Windows 桌面便签

### 1. 准备 Python 环境（推荐 Python 3.11+）
```powershell
conda create -n feishu-memo -c conda-forge python=3.13 -y
conda activate feishu-memo
pip install -r requirements.txt
```

### 2. 运行或打包为独立 `轻便签.exe`
- **直接源码运行**：
  ```powershell
  python windows/app.py
  ```
- **打包为独立 EXE（推荐，可直接用蓝色图标固定到任务栏）**：
  ```powershell
  pip install pyinstaller
  python build_exe.py
  ```
  打包产物位于 `dist/轻便签/轻便签.exe`，双击打开后在任务栏蓝色图标上右键选择「**固定到任务栏**」即可。

### 3. 首次连接与日常操作
1. 点击右上角齿轮 `⚙` 打开设置面板，填入 `App ID`、`App Secret` 及多维表格完整链接（`Table ID` 可留空自动识别），点击「**测试连接并保存**」。
2. **外观自定义**：点击调色盘图标可切换 5 套情景颜色、调节不透明度（20%~100%）以及选择或锁定默认打开大小。
3. **高效快捷键**：任意软件下按 `Alt+Q` 唤起并聚焦输入框，回车写入，按 `Esc` 退回原窗口；按 `Win+D` 回到桌面时便签依然稳稳贴在桌面上。

---

## 第三步：iPhone 桌面小组件（免 Mac、免 $99 开发者费）

### 1. 安装 Scriptable 脚本与小组件
1. 在 iPhone App Store 免费下载 **Scriptable**。
2. 打开 Scriptable → 右上角 `+` 新建脚本 → 完整粘贴 [ios/FeishuMemoWidget.example.js](ios/FeishuMemoWidget.example.js) 的内容，命名为 `FeishuMemoWidget`。
3. 修改脚本顶部 `CONFIG` 中的 `appId`、`appSecret`、`appToken`（支持直接粘贴 `/wiki/` 或 `/base/` 链接，`tableId` 可留空自动识别）。
4. 点右下角 `▶` 试跑一次确认连通。
5. 回到 iPhone 桌面长按空白处 → `+` → 搜索 **Scriptable** → 选择小 / 中 / 大号小组件添加 → 编辑小组件选择 `FeishuMemoWidget`。

### 2. （可选）配置“锁屏 / 背面轻点 1 秒速记”快捷指令
1. 打开 iPhone 自带「**快捷指令**」App → 新建快捷指令，命名为 `记一条`。
2. 添加动作 1：**要求输入**（类型选文本，提示语填 `随手记一条…`）。
3. 添加动作 2：**URL 编码**（输入选上一步的「提供的输入」）。
4. 添加动作 3：**打开 URL**，地址填：
   ```text
   scriptable:///run/FeishuMemoWidget?text=（插入上一步的 URL 编码结果）
   ```
5. 将该快捷指令添加到锁屏小组件，或在「设置 → 辅助功能 → 触控 → 轻点背面」中绑定，随时 1 秒入库。

---

## 第四步：Android 手机 / 平板原生 APK（本机免装 Java / Android Studio）

`android/` 是纯原生 Kotlin 工程（无 Compose / OkHttp / Room 臃肿依赖，安装包仅约 3 MB），自带可拉伸、支持桌面原地勾选的原生小组件。

### 1. 通过 GitHub Actions 免费云端编译 APK
1. Fork 本仓库（或将代码推送到你的 GitHub 仓库的 `main` 分支）。
2. 打开仓库顶部的 **Actions** 页面 → 选择 **Build Android APK**（推送代码会自动触发，也可点击 **Run workflow** 手动触发，耗时约 1~2 分钟）。
3. 构建完成后进入该次任务底部的 **Artifacts**，下载 **`LightMemo-Android-APK`**，解压得到 **`LightMemo-轻便签.apk`** 安装到手机或平板。

### 2. 10 秒完成配置与添加小组件
1. 打开手机/平板上的「轻便签」→ 点击右上角齿轮 `⚙`。
2. 可直接把 Windows 端生成的 `config.json` 全选复制到顶部「快捷导入」框，点「**一键填入**」→「**测试连接并保存**」。
3. 回到安卓桌面长按空白处 → 添加微件/小组件 → 拖出「**轻便签 · 待办清单**」，自由拉伸尺寸即可使用。

---

## 安全与隐私说明

- **完全直连飞书，无第三方中转服务器**：所有网络请求仅在你的设备与 `open.feishu.cn` 之间直接通信。
- **凭据仅保存在本地设备**：Windows 存在本地 `config.json`，Android 存在应用私有 `SharedPreferences`，iPhone 存在你本机 Scriptable 脚本中。
- `.gitignore` 已默认排除 `config.json`、`ios/FeishuMemoWidget.js`、`data/`、`dist/`、`*.apk`、`*.keystore` 等本地敏感与构建产物，请勿手动强制提交个人凭据。

---

## 常见问题（FAQ）

- **Q：勾选「已完成」后数据会彻底丢失吗？**  
  A：不会。勾选会先划删除线沉底；点击「清理已完成」会将状态批量改为 `已归档`（从各端便签隐藏），所有历史记录仍完整保留在飞书多维表格后台，随时可复盘或恢复。
- **Q：多维表格建在知识库里，链接是 `/wiki/...` 没有 `table=` 参数怎么办？**  
  A：三端均内置了知识库自动解析：开通 `wiki:wiki:readonly` 权限后，直接粘贴 `/wiki/...` 完整链接并留空 `Table ID`，程序会自动解析真正的 `app_token` 和第一张数据表 `table_id`。
- **Q：为什么不默认做高频定时轮询？**  
  A：为了保护笔记本、iPhone 和 Android 平板续航。三端采用事件触发同步（打开/唤起/聚焦/悬停/操作时秒拉取），平时闲置 0 后台耗电；如果 Windows 端确实需要定时轮询，可在 `⚙` 设置里把「定时轮询」从 `0` 改为所需秒数（≥ 15）。

---

## 目录结构

```text
light-memo/
├── README.md                              # 项目说明与配置手册
├── LICENSE                                # MIT 开源协议
├── docs/architecture.svg                  # 系统架构矢量图
├── .github/workflows/build-android.yml    # GitHub Actions 免费云端编译 Android APK
├── requirements.txt                       # Windows 端 Python 依赖（仅 3 个轻量包）
├── config.example.json                    # Windows 配置模板
├── build_exe.py / build_exe.bat           # Windows 一键打包独立 轻便签.exe
├── install_shortcut.py                    # Windows 开始菜单快捷方式生成脚本
├── windows/                               # Windows 端 Python + PyWebView 桌面便签
├── ios/                                   # iPhone Scriptable 小组件与 WebView 界面模板
└── android/                               # Android 原生 Kotlin App + 原地勾选桌面小组件
```

---

## License & 免责声明

- 本项目采用 [MIT License](LICENSE) 开源，欢迎自由使用、二次开发与提交 PR。
- **免责声明**：本项目为基于飞书开放平台公开 API 开发的第三方个人开源工具，与飞书（Feishu / Lark）及字节跳动无任何官方隶属、授权或合作关系；「飞书」及相关标识归其各自权利人所有。
