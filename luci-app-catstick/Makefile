# MortOP in-tree package: 猫棒管理 (GPON SFP stick, 8311 firmware, PRX126)
# Unlike cfpick this package lives in the MortOP repo and is copied into
# package/ by diy-part1.sh; it is not an external feed.

include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-catstick
PKG_VERSION:=1.0.0
PKG_RELEASE:=1
PKG_LICENSE:=GPL-2.0-only
PKG_MAINTAINER:=MortOP

LUCI_TITLE:=猫棒管理 - GPON SFP 猫棒 (8311 固件) 监控与管理
LUCI_PKGARCH:=all

define Package/$(PKG_NAME)/description
  Manage the 8311-community-firmware GPON SFP 猫棒 (MaxLinear PRX126, e.g.
  WAS-110 compatible) from MortOP: LuCI settings page for the stick
  connection, standalone web console for PON/optical status, SFP info,
  system info, logs and reboot. Talks to the stick over its LAN management
  interface (HTTPS + ubus).
endef

LUCI_DEPENDS:=+luci-base +uhttpd +curl

define Package/$(PKG_NAME)/conffiles
/etc/config/catstick
endef

define Package/$(PKG_NAME)/postinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
/etc/init.d/catstick-web enable >/dev/null 2>&1
/etc/init.d/catstick-web restart >/dev/null 2>&1
/etc/init.d/rpcd reload 2>/dev/null || /etc/init.d/rpcd restart 2>/dev/null
exit 0
endef

define Package/$(PKG_NAME)/prerm
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
/etc/init.d/catstick-web stop >/dev/null 2>&1
/etc/init.d/catstick-web disable >/dev/null 2>&1
exit 0
endef

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
