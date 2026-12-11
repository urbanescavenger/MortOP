# MortOP in-tree package: Caddy 管理 (最小版)
# 只做三件事：编辑 /etc/caddy/Caddyfile（validate → 备份 → 写入 → reload/restart
# → 失败回滚）、服务启停/开机自启、日志查看。不生成配置，layer4/webdav 照写。
# 先通过 caddy-pkg.yml 出 apk 在 158 上实测；稳定后再由 diy-part1.sh 拷进
# package/ 随固件发布（与 luci-app-dockermort 相同的路径）。

include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-caddy
PKG_VERSION:=0.1.0
PKG_RELEASE:=1
PKG_LICENSE:=GPL-2.0-only
PKG_MAINTAINER:=MortOP

LUCI_TITLE:=Caddy 管理（配置编辑 / 校验 / 回滚）
LUCI_PKGARCH:=all

define Package/$(PKG_NAME)/description
  Minimal LuCI page for the MortOP firmware's Caddy binary. Edits the
  hand-written /etc/caddy/Caddyfile: validates with `caddy validate`,
  backs up the current file, writes the new one, then reloads (falls
  back to restart when the admin API is off) and rolls back if Caddy
  fails to come up. Also provides service start/stop/restart, boot
  autostart and log viewing. Config is never generated from UCI, so
  layer4 / webdav blocks work as written.
endef

LUCI_DEPENDS:=+luci-base +rpcd-mod-ucode +ucode +ucode-mod-fs +ucode-mod-uci +coreutils-timeout

define Package/$(PKG_NAME)/postinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
# rpcd loads /usr/share/rpcd/ucode/*.uc at startup; reload so the page works
# without a reboot.
/etc/init.d/rpcd reload 2>/dev/null || /etc/init.d/rpcd restart 2>/dev/null
exit 0
endef

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
