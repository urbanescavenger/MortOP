# luci-app-caddy（MortOP 最小版）

给 MortOP 固件里那份带 `layer4 + webdav` 的 Caddy 二进制一个 LuCI 管理页。
**不生成配置**：页面直接编辑手写的 `/etc/caddy/Caddyfile`，所以 layer4 之类
的写法原样保留。

## 功能

- 查看服务状态：运行中/停止、pid、版本、已编入的顶层 layer4/webdav
  模块（不展开 layer4.* 子模块）、配置文件大小/修改时间、备份数量
- 编辑 Caddyfile：
  - **仅校验**：`caddy validate`，不落盘
  - **保存并应用**：validate → 备份旧文件（保留最近 5 份）→ 写入 →
    先 `caddy reload`：
    - reload 成功 → 完成；
    - admin 接口不可达（Caddyfile 里 `admin off`）→ 自动
      `/etc/init.d/caddy restart`；
    - admin 可达但新配置被拒绝（例如端口被占）→ 旧配置仍在运行，
      **只回滚文件、不重启**，避免无谓停机；
    - restart 后进程不在 → 回滚旧文件并再次 restart
- 服务操作：启动 / 停止 / 重启、开机自启开关
- 日志：`logread -e caddy` 最近 200/300 行，可手动刷新

## 文件

```
luci-app-caddy/
├── Makefile
├── htdocs/luci-static/resources/view/caddy/overview.js   # 页面
└── root/usr/share/
    ├── luci/menu.d/luci-app-caddy.json                   # 菜单：服务 → Caddy
    ├── rpcd/acl.d/luci-app-caddy.json                    # ACL
    └── rpcd/ucode/caddy.uc                               # 后端
```

后端只依赖 `rpcd-mod-ucode` / `ucode-mod-fs` / `coreutils-timeout`，不需要
在路由器上编译任何东西。

## 构建

推送到 `openwrt-official` 触发 `.github/workflows/caddy-pkg.yml`，用 OpenWrt
25.12.6 SDK 只编这个包，产物是 `luci-app-caddy-*.apk`。也可以手动
`workflow_dispatch`。

本地安装（25.12 / apk）：

```sh
apk add --allow-untrusted /tmp/luci-app-caddy-*.apk
```

安装后 postinst 会 reload rpcd；刷新 LuCI 即可在「服务 → Caddy」看到页面。

## 说明

- 菜单依赖 `/usr/bin/caddy` 可执行，没有该二进制的系统不会显示入口。
- 配置路径固定为 `/etc/caddy/Caddyfile`，与固件里的
  `files/etc/init.d/caddy` 一致；`/etc/caddy/` 已在 `sysupgrade.conf` 里保留。
- 暂存文件写在 `/tmp/caddy-staged.Caddyfile`，不污染 `/etc`。
- 本包先出 apk 实测，稳定后再由 `diy-part1.sh` 拷进 `package/` 随固件发布。
