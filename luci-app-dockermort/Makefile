# MortOP in-tree package: MortOP 自研 Docker 管理 LuCI 页面
# 功能：容器列表/启停/日志、一键更新（compose pull + up）、导出 inspect/compose、docker 命令行
# 先在 158 上 scp 实测；稳定后由 diy-part1.sh 拷进 package/ 随固件发布。

include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-dockermort
PKG_VERSION:=0.1.0
PKG_RELEASE:=1
PKG_LICENSE:=GPL-2.0-only
PKG_MAINTAINER:=MortOP

LUCI_TITLE:=MortOP Docker 管理
LUCI_PKGARCH:=all

define Package/$(PKG_NAME)/description
  MortOP's own Docker management page for OpenWrt LuCI: container list,
  start/stop/restart, live logs, one-click update (compose pull + up),
  config export (inspect JSON / generated docker-compose.yml) and a
  docker command line restricted to the `docker` binary.
endef

LUCI_DEPENDS:=+luci-base +dockerd +docker-compose

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
