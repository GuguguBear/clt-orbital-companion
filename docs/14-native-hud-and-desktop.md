# 14 · 迷你 HUD、安装器与桌面应用化（v3.0.0）

适用版本：**v3.0.0**（版本唯一来源：[package.json](../package.json)）<br>
关联文档：[原生动作与自动化](13-native-actions.md) · [原生桌面界面](12-companion-ui.md) · [Rust 后台说明](../rust/README.md) · [验证报告](07-verification.md)

## 1. 原生迷你 HUD

v3.0.0 增加了一个**可选的非 Web 原生悬浮 HUD**，由同一个 `clt-backend.exe` 在现有 Win32 主线程上创建，不引入 WebView、Electron、Python 或第二个进程。

![原生迷你 HUD（v3.0.0）](screenshots/companion-mini-hud.png)

- 窗口类：`CltMiniHud`，`WS_POPUP`，`WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE`（不进入任务栏、不抢焦点）；偏好开启时带 `WS_EX_TOPMOST`；开启鼠标穿透时带 `WS_EX_LAYERED | WS_EX_TRANSPARENT`。
- 默认尺寸 **380×92 px**（100% DPI；按系统 DPI 缩放）；默认位于主显示器工作区右上角，避开任务栏。
- 内容：品牌行 + `LIVE`/`WAIT`/`OFFLINE` 状态 + 本地时间；CPU、内存、GPU、下行网速四项（`CPU/MEM/GPU/NET ↓`）。数值来自服务线程的 telemetry 快照；服务停止/重启失败时显示 `OFFLINE`，不会伪造数值。GPU 不存在时显示 `--`（与遥测语义一致）。
- 关闭“始终置顶”后会按普通窗口层级显示；关闭“鼠标穿透”后可以在 Mini HUD 上按住拖动，位置保存到 `ui.json`。
- 开启“全屏时隐藏”时，会按前台窗口所在显示器的 `rcMonitor` 检测：前台窗口覆盖整个显示器时隐藏 Mini HUD，退出全屏后恢复。Shell 的 `Progman`/`WorkerW`/`Shell_TrayWnd` 不会误触发。该检测是针对前台窗口的启发式，不读取屏幕内容、不挂钩游戏输入、不绕过任何反作弊。
- 迷你 HUD 只显示本机遥测摘要，不显示主机名、窗口标题、通知正文、进程名或 token；无 AI 阶段/字幕。
- 通过 Companion Center 的 **“迷你 HUD”** 按钮或托盘菜单切换显示。托盘菜单还提供：
  - `Mini HUD: Show/Hide`
  - `Mini HUD click-through: ON/OFF`
  - `Mini HUD always on top: ON/OFF`
  - `Mini HUD hide on fullscreen: ON/OFF`
- 界面偏好文件：`%LOCALAPPDATA%\CLT-ORBITAL\ui.json`（`CLT_UI_CONFIG` 可覆盖，用于测试）。损坏或部分字段缺失时使用安全默认值；默认 `miniHud=false`（不打扰首次启动），其余开关默认开。字段：

```json
{
  "miniHud": true,
  "miniHudClickThrough": true,
  "miniHudAlwaysOnTop": true,
  "miniHudHideFullscreen": true,
  "miniHudX": null,
  "miniHudY": null
}
```

> 迷你 HUD 的遥测来源与 HUD/WE 使用的是同一个服务快照。它不写日志正文、不读取剪贴板或屏幕；关闭窗口只隐藏 Companion Center，Mini HUD 会按自己的偏好继续显示。

## 2. 正式安装、开始菜单与卸载

`npm run rust:install` 现在会：

1. 把 release `clt-backend.exe` 复制到 `%LOCALAPPDATA%\CLT-ORBITAL\bin\clt-backend.exe`；
2. 复制卸载脚本到 `%LOCALAPPDATA%\CLT-ORBITAL\uninstall.ps1`；
3. 写入 `bin\project-root.txt` 与 `%LOCALAPPDATA%\CLT-ORBITAL\project-root.txt`；
4. 创建桌面 **`CLT ORBITAL.lnk`** 与开始菜单 **`CLT ORBITAL.lnk`**（目标为已安装 exe，工作目录为项目根，图标使用嵌入品牌图标）；
5. 创建开始菜单 **`Uninstall CLT ORBITAL.lnk`**，调用 `powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%LOCALAPPDATA%\CLT-ORBITAL\uninstall.ps1"`；
6. 检查 Low Integrity 标签并运行已安装 exe 的 `--version`（管道方式）验证。

`CLT_SKIP_SHORTCUT=1` 可跳过快捷方式；`CLT_SHORTCUT_DIR` 与 `CLT_START_MENU_DIR` 可覆盖目标目录（测试/无桌面环境）。`scripts/create-shortcuts.ps1` 是独立的纯 ASCII 辅助脚本；`scripts/install-rust.mjs` 通过参数调用它，避免内联 PowerShell 引号问题。

### 2.1 卸载

- 开始菜单 `Uninstall CLT ORBITAL`，或在本机项目目录运行 `npm run rust:uninstall`。
- 脚本会先检查是否仍有 `clt-backend.exe` 进程；若有则提示先从托盘退出并**不删除**任何文件，避免运行时半卸载。
- 默认移除：桌面与开始菜单快捷方式、`%LOCALAPPDATA%\CLT-ORBITAL\`（含 exe、hints、日志、界面偏好及卸载脚本副本）。**保留** `%APPDATA%\CLT-ORBITAL\` 中的 AI 厂商配置、动作配置/审计与模型缓存，并尝试移除可选的登录自动启动任务。
- `npm run rust:uninstall -- -Purge`（或 `uninstall.ps1 -Purge`）额外删除 `%APPDATA%\CLT-ORBITAL\`；这是不可逆删除，请先备份需要的 AI/动作配置与审计。
- 卸载**不会**删除项目目录、Wallpaper Engine 项目、`.clt-process-token` 或任何壁纸资源。

### 2.2 升级正在运行的旧版

安装器遇到目标 exe 正在运行时，会先把它重命名为同目录的 `clt-backend.old-<时间戳>.exe`，再把新版本写入稳定的 `clt-backend.exe` 路径；旧进程保持运行不受影响（Windows 允许重命名已加载的 exe）。随后：

- 桌面/开始菜单快捷方式和 hint 已指向新版本路径；
- 旧进程退出后，用户再双击 `CLT ORBITAL` 即加载新版本；
- 安装期间如果新文件复制失败会尝试恢复原文件名；
- 旧的重命名副本在后续安装中尽力清理；仍被旧进程占用时保留，不影响使用。

安装器会打印明确提示（英文）：旧版可执行文件仍在运行、新版本已安装到稳定路径；请退出旧 `CLT Companion` 托盘后再次启动快捷方式以加载新版本。本轮已在 **v2.6.0 正在运行期间**于本机验证了这一升级路径，旧 PID 全程未被结束。

## 3. 登录时自动启动（可选）

托盘菜单提供 `Auto-start at logon: ON/OFF`：

- 点击启用时先显示原生确认框，说明将创建一个 **Windows 计划任务** `CLT ORBITAL Companion`：当前用户登录时以**最高可用权限**启动当前已安装的 exe 的 `--tray` 模式，因此不再弹 UAC；确认后调用 `schtasks.exe /Create /F /TN "CLT ORBITAL Companion" /SC ONLOGON /RL HIGHEST /TR "\"<exe>\" --tray"`（`CREATE_NO_WINDOW`，不会闪控制台）。
- 再次点击会确认并删除该任务。该能力只在已安装的 release 构建中开放；debug 构建不修改任务计划程序。
- 这是一个**管理员权限的登录自启动**选项，默认关闭；如果只需要偶尔使用，建议保持关闭。卸载脚本会尝试删除任务（非管理员会话可能失败并提示到任务计划程序中移除）。
- 本机没有在本轮自动化中真正创建计划任务（自动化会话不能批准 UAC）；任务命令字符串由单测守卫，实际登录启动行为需在本机人工确认。

## 4. 版本检查与更新提示

- CLI：`clt-backend.exe --check-update`，显式请求 GitHub Releases API（`GuguguBear/clt-orbital-companion`，只读），打印当前版本、最新已发布版本、发布时间、发布页和截断的 release notes。非正常启动路径不会访问 GitHub。
- 当前仓库还没有已发布的 GitHub Release，因此本机实测输出为“未找到已发布的 GitHub Release”，退出码 0；网络失败/HTTP 错误才返回非零。`--check-update` 不会下载或执行任何更新包，也没有自动更新器。
- 托盘菜单 `Open Releases Page` 打开 releases/latest 页面，供用户自行查看；版本比较函数支持 `v` 前缀与缺省补零（如 `3.0` 与 `2.9.9`），并有单元测试。
- 由于 release 未签名，未来即使提供下载包也建议用户自行核对哈希/来源；本版**不会**静默下载。

## 5. 托盘菜单、窗口与提示汇总

v3.0.0 的完整功能托盘菜单（按顺序）：

1. 状态（Running/Stopped）
2. `Open Companion Center`
3. `Open Actions Center`
4. `Open AI Console`
5. `Copy Shared Token`
6. `Open Logs Folder`
7. `Mini HUD: Show/Hide`
8. `Mini HUD click-through: ON/OFF`
9. `Mini HUD always on top: ON/OFF`
10. `Mini HUD hide on fullscreen: ON/OFF`
11. `Auto-start at logon: ON/OFF`
12. `Open Releases Page`
13. `Restart Companion`
14. `Quit CLT Companion`

Companion Center 现在有 **7 个按钮**：打开 AI 控制台、复制共享令牌、打开日志、重启服务、退出伴侣、**动作中心**、**迷你 HUD**。服务停止/重启失败时“打开 AI 控制台”与“动作中心”禁用（两者依赖本地服务/AI Bridge）；复制共享令牌、打开日志、重启服务、退出伴侣仍可用；Mini HUD 按钮始终可用，并按偏好显示。窗口仍展示单进程 PID、监听地址与版本 v3.0.0。

## 6. 验证与限制

- 本机 GUI 测试（Medium Integrity、debug 副本、零参数、隔离端口/互斥量/偏好文件）验证了 7 个按钮、Mini HUD 的窗口类/尺寸/置顶/穿透/任务栏隐藏、显示/隐藏与偏好持久化、Mini HUD 在服务离线时的 OFFLINE 状态、关闭主窗口不影响 Mini HUD、同 PID 重启、端口冲突/恢复与退出销毁；同时用原生确认框的真实“否”按钮验证了动作取消与审计。共 **34 项检查通过**。
- 高 DPI/多显示器混合缩放下的 Mini HUD 尺寸与全屏隐藏、真实登录后的自动启动任务、以及卸载器的真实删除路径仍需在实际桌面人工确认；自动化覆盖了窗口风格、偏好往返、脚本语法与安装器输出。
- Mini HUD 是遥测摘要，不替代 Companion Center/WE 的完整 HUD；它不显示主题皮肤、AI 字幕或事件流。
- 完整功能入口仍会请求管理员权限；自动启动计划任务以最高权限运行，这是用户显式同意的便捷性与安全取舍。未签名、UAC 与 Low Integrity 边界见 [12](12-companion-ui.md)。
- 当前运行中的旧版伴侣不会被安装器或验证自动结束；升级后需要用户从旧托盘退出并重新打开快捷方式。
