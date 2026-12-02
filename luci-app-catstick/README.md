# luci-app-catstick（猫棒管理）

MortOP 内置的 GPON SFP「猫棒」（8311 社区固件，MaxLinear PRX126，如 WAS-110）管理应用。

面向的是 **MortOP 主路由 ↔ 光猫棒** 的场景：猫棒通过 `eth1` 上的专用管理口
（默认 `192.168.11.2/24`，猫棒 `192.168.11.1`）互联，猫棒负责 PON 侧注册和 PPPoE 穿透。

## 架构

与 luci-app-cfpick 相同的模式：

- **LuCI 页面**（菜单「服务 → 猫棒管理」）：`console.js`（打开控制台 + 状态）、`settings.js`（猫棒地址/密码、控制台端口等 UCI 配置）
- **独立控制台**：第二个 uhttpd 实例（`catstick-web`，默认端口 `17545`，免登录、局域网可访问，可用 `web_enabled` 关闭），静态页面 + `/cgi-bin/api`（ucode CGI）
- **数据通道**：控制台后端用 curl 经 HTTPS 访问猫棒的 LuCI/ubus：
- PON/光模块/告警/FEC：`/cgi-bin/luci/admin/8311/pontop/*`（8311 固件的纯文本状态页）
- 系统信息：ubus `system board` / `system info`
- 日志：ubus `file exec`（猫棒 ACL 仅放行 `/sbin/logread -e ^`、`/bin/dmesg -r`）
- 重启猫棒：ubus `file exec` `/sbin/reboot`
- **配置**（「配置」标签页）：完整复刻 8311 原生配置页，五个分组（PON / VLAN / 设备 / SFP / 管理）+ Hook 脚本编辑。
- 读取：解析猫棒 `/cgi-bin/luci/admin/8311` 页面（字段名、当前值、选项、依赖关系都从页面实时解析）
- 保存：原样 POST 到猫棒原生的 `/cgi-bin/luci/admin/8311/save` 端点，由猫棒固件按字段 diff 决定写不写 fwenv；与原生页行为完全一致（含 base64 处理等 quirks）
- PON 身份类字段（gpon_sn/vendor_id/reg_id_str/loid/lpwd/pon_mode/mib_file 等）改动前有强确认
- Hook 脚本：读写 `/ptconf/8311/vlan_fixes_hook.sh`（8311 原生 `get_hook_script` / `save_hook_script` 端点）
- **LuCI 侧 rpcd 插件** `catstick.uc`：只提供 `status`（控制台状态）和 `test`（连接测试）两个轻量方法。

## 开发注意

- ucode 陷阱（本仓库实测踩过的坑）：
- `index(s, needle)` 没有 offset 参数，且找不到返回 -1；需要从某处开始找就 `substr` 后再 `index`

- `json()` 只解析/流式读取 JSON，**不能序列化** — 发 JSON 要自己拼（见 `json_str`/`json_value`）。
- `fs.popen(...).read()` 不返回 `null`，必须用 `read('all')`；`x.read(n)` 会一直返回空串而死循环。
- 报错用 `die(msg)`，没有 `throw`；`try {} catch (e)` 可以捕获 `die`。
- uhttpd 下 stdin 必须按 `CONTENT_LENGTH` 读取，不能等 EOF（uhttpd 不关 stdin，直接 EOF 会挂死）。
- 文件必须是 **LF** 行尾，`#!/usr/bin/env ucode` 遇到 CRLF 会直接 `can't execute 'ucode\r'`。
- rpcd 的 ucode 插件导出格式：`return { 插件名: { 方法: { call: function() {...} } } }`，少这一层包裹方法不会被注册。
- 猫棒的 `poe…/ubus` 登录：先 `ubus` 登录拿 `ubus_rpc_session`（缓存 240s），Web 页面需单独的 `sysauth` cookie（curl cookie jar，403 时自动重新登录一次）。
- `pontop/*` 是 8311 固件**纯文本**输出，用 `parse_kv()` 按 `Key : value` 解析；`raw` 接口白名单见 CGI 里的 `RAW_WHITELIST`。

## 构建

`diy-part1.sh` 把本目录拷到 `package/luci-app-catstick`；`.config` 选中 `CONFIG_PACKAGE_luci-app-catstick=y`。

## 安装后

- LuCI「服务 → 猫棒管理 → 设置」：填猫棒密码（`/etc/config/catstick`，root 可读），点「测试连接」验证。
- 「控制台」页 →「打开猫棒控制台」→ `http://<路由器IP>:17545/`。
- 控制台默认**免登录**；如需登录保护，`uci set catstick.global.web_password='<salt>$<sha256(salt:password)>'`（盐同 cfpick 的 make_password 算法）。
