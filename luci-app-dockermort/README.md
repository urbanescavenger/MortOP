# luci-app-dockermort

MortOP 自研的 Docker 管理 LuCI 页面（填补官方 luci-app-dockerman 用得不顺手的问题）。

## 功能

- **容器总览**：名称/镜像/状态/端口/compose 归属，5 秒自动刷新
- **启停/重启**：单容器操作，带结果提示
- **日志**：tail 100/200/500/1000 行，Modal 内滚动查看
- **一键更新**：compose 管理的容器执行 `compose pull + up -d --no-deps`；非 compose 容器 pull 镜像后按 `docker inspect` 重建（保留网络/端口/挂载/环境变量/restart policy，不保 compose 之外的极端自定义参数）
- **导出配置**：
  - `inspect.json`（docker inspect 原始输出）
  - `compose.yml`（按 inspect 生成的 compose 草稿，供备份/迁移参考，导入前需人工核对；**含环境变量原值，可能含密码**）
- **docker 命令行**：网页内执行 `docker …` 单条命令（禁止管道/重定向/链接/子 shell，120s 超时，256KB 输出上限），以 root 执行
- **镜像管理**：列表（占用状态/大小）、拉取、删除（支持强制）、清理未使用镜像（`image prune`）
- **新建容器**：粘贴 `docker run …` 一键解析填表（或手填）；端口/挂载/环境变量/cap-add 动态行；支持 --network/--restart/--hostname/--user/--entrypoint/--privileged
- **配置页**（`dockermort/config`）：dockerd 运行状态/版本/data_root、开机自启开关（rc.d 软链）、docker0 网桥诊断（UP/地址/veth 数）与一键修复（补 172.17.0.1/16 + `link set up`）

## 菜单结构

`admin/services/dockermort`（Docker 管理，firstchild）
- `容器`（index）：容器列表 + 镜像 + docker 命令行
- `配置`（config）：dockerd 状态 + docker0 修复 + 开机自启

## 安全提示

- 后端以 root 执行 `docker` 命令——页面等价于 router root shell，仅限可信 LAN + LuCI 登录用户使用；请勿暴露到 WAN。
- 命令行限制故意保守：只要不想让它成为任意 RCE，就别放开元字符限制。

## 目录结构

标准 LuCI app 布局（ucode 后端 + JS 视图）：

```
root/usr/share/rpcd/ucode/dockermort.uc     # rpcd 后端（ubus 对象 dockermort）
root/usr/share/rpcd/acl.d/luci-app-dockermort.json
root/usr/share/luci/menu.d/luci-app-dockermort.json   # admin/services/dockermort
htdocs/luci-static/resources/view/dockermort/index.js  # 视图(容器+镜像+命令行)
htdocs/luci-static/resources/view/dockermort/config.js # 配置页(dockerd 状态 + docker0 修复)
```

## 安装

开发调试（不进固件）：

```sh
scp root/usr/share/rpcd/ucode/dockermort.uc root@192.168.31.158:/usr/share/rpcd/ucode/
scp root/usr/share/rpcd/acl.d/luci-app-dockermort.json root@192.168.31.158:/usr/share/rpcd/acl.d/
scp root/usr/share/luci/menu.d/luci-app-dockermort.json root@192.168.31.158:/usr/share/luci/menu.d/
mkdir -p /www/luci-static/resources/view/dockermort
scp htdocs/luci-static/resources/view/dockermort/index.js root@192.168.31.158:/www/luci-static/resources/view/dockermort/
ssh root@192.168.31.158 /etc/init.d/rpcd restart
```

固件内置：在 `diy-part1.sh` 里仿 `luci-app-catstick` 拷贝本目录到 `package/`，`.config` 加 `CONFIG_PACKAGE_luci-app-dockermort=y` 后走 CI。
