# MortOP in-tree package: Caddy 管理
# 三个页面：概览（状态/启停/自启/日志）、配置（编辑 Caddyfile，validate →
# 备份 → 写入 → reload/restart → 失败回滚）、内核（Caddy 二进制升级 +
# 本 LuCI 应用升级）。配置不从 UCI 生成，layer4/webdav 照写。
# 先通过 caddy-pkg.yml 出 apk 并发布滚动 Release；稳定后再由 diy-part1.sh
# 拷进 package/ 随固件发布（与 luci-app-dockermort 相同的路径）。

include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-caddy
PKG_VERSION:=0.2.0
PKG_RELEASE:=1
PKG_LICENSE:=GPL-2.0-only
PKG_MAINTAINER:=MortOP

LUCI_TITLE:=Caddy 管理（概览 / 配置 / 内核升级）
LUCI_PKGARCH:=all

define Package/$(PKG_NAME)/description
  LuCI pages for the MortOP firmware's Caddy binary, in three tabs:
  overview (status, service control, boot autostart, logs), config
  (edit the hand-written /etc/caddy/Caddyfile; validates with
  `caddy validate`, backs up, writes, reloads or restarts, rolls back
  on failure) and kernel (upgrade the Caddy binary from the official
  download portal with layer4/webdav checks, and upgrade this LuCI app
  from the repository's rolling GitHub release with SHA256 verification).
  Config is never generated from UCI, so layer4 / webdav blocks work as
  written.
endef

LUCI_DEPENDS:=+luci-base +rpcd-mod-ucode +ucode +ucode-mod-fs +ucode-mod-uci +coreutils-timeout +curl

define Package/$(PKG_NAME)/postinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
# rpcd loads /usr/share/rpcd/ucode/*.uc at startup; reload so the page works
# without a reboot. When the in-app upgrader runs this from a detached job,
# reloading rpcd does not affect that job (it is in its own session).
/etc/init.d/rpcd reload 2>/dev/null || /etc/init.d/rpcd restart 2>/dev/null
exit 0
endef

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
