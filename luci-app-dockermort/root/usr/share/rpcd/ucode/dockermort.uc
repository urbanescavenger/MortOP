'use strict';

// rpcd backend for luci-app-dockermort.
// Thin wrappers around the docker CLI + inspect; no external deps.

const fs = require('fs');

const SHELL = '/bin/sh';
const MAX_OUT = 262144; // 256 KiB cap for any captured output

function shquote(s) {
	return "'" + replace('' + s, "'", "'\\''") + "'";
}

function joinstr(arr, sep) {
	let s = '';
	for (let i = 0; i < length(arr); i++) {
		if (i) s += sep;
		s += arr[i];
	}
	return s;
}

function run(cmdline, timeout) {
	timeout = timeout || 60;
	let argv = 'timeout -s KILL ' + int(timeout) + ' ' + SHELL + ' -c ' +
		shquote(cmdline + ' 2>&1');
	let p = fs.popen(argv, 'r');
	if (!p)
		return { rc: -1, output: 'failed to spawn shell' };
	let out = p.read('all') || '';
	let rc = p.close();
	if (length(out) > MAX_OUT)
		out = substr(out, 0, MAX_OUT) + '\n...[truncated]';
	return { rc: rc, output: out };
}

function valid_name(n) {
	return !!match(n, /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/);
}

function file_base(cfg_file) {
	let parts = split(cfg_file, '/');
	return parts[length(parts) - 1] || cfg_file;
}

function list_containers() {
	let ps = run('docker ps -a --no-trunc --format \'{{json .}}\'', 20);
	if (ps.rc != 0)
		return { error: ps.output };

	let rows = [];
	let raw = split(ps.output, '\n');
	for (let i = 0; i < length(raw); i++) {
		let line = trim(raw[i]);
		if (line == '')
			continue;
		let c = json(line);
		if (c)
			push(rows, c);
	}

	// One batch inspect for compose labels / network / restart policy.
	let names = [];
	for (let i = 0; i < length(rows); i++)
		push(names, shquote(rows[i].Names));

	let byname = {};
	if (length(names) > 0) {
		let ins = run('docker inspect ' + joinstr(names, ' '), 60);
		try {
			let arr = json(ins.output);
			if (arr) {
				for (let i = 0; i < length(arr); i++) {
					let it = arr[i];
					byname[replace(it.Name, /^\//, '')] = it;
				}
			}
		} catch (e) {}
	}

	let out = [];
	for (let i = 0; i < length(rows); i++) {
		let r = rows[i];
		let inf = byname[r.Names] || {};
		let cfg = inf.Config || {};
		let host = inf.HostConfig || {};
		let labels = cfg.Labels || {};

		push(out, {
			name: r.Names,
			image: r.Image,
			state: r.State,
			status: r.Status,
			ports: r.Ports || '',
			created: r.CreatedAt || '',
			compose: labels['com.docker.compose.project'] || '',
			compose_service: labels['com.docker.compose.service'] || '',
			config_files: labels['com.docker.compose.project.config_files'] || '',
			network: host.NetworkMode || '',
			restart: (host.RestartPolicy && host.RestartPolicy.Name) || ''
		});
	}
	return { containers: out };
}

function container_action(name, action) {
	if (!valid_name(name))
		return { error: 'invalid container name' };
	if (action != 'start' && action != 'stop' && action != 'restart')
		return { error: 'invalid action' };
	return run('docker ' + action + ' ' + shquote(name), 90);
}

function container_logs(name, tail) {
	if (!valid_name(name))
		return { error: 'invalid container name' };
	let t = int(tail) || 200;
	if (t < 1) t = 1;
	if (t > 2000) t = 2000;
	return run('docker logs --tail ' + t + ' --timestamps ' + shquote(name), 30);
}

function exec_command(cmd) {
	let c = trim('' + (cmd || ''));
	// Only allow a single plain `docker ...` invocation: no chaining,
	// redirects, substitution or pipes. (Pipes would trivially become
	// an arbitrary root shell.)
	if (!match(c, /^docker(\s|$)/))
		return { error: '只允许 docker 开头的命令' };
	if (match(c, /[;&|><`]|\$\(|\n/))
		return { error: '不允许管道/重定向/命令链接;多条命令请分开执行' };
	return run(c, 120);
}

function inspect_one(name) {
	let r = run('docker inspect ' + shquote(name), 20);
	if (r.rc != 0)
		return null;
	let arr = json(r.output);
	if (!arr || !length(arr))
		return null;
	return arr[0];
}

function update_container(name) {
	if (!valid_name(name))
		return { error: 'invalid container name' };
	let inf = inspect_one(name);
	if (!inf)
		return { error: 'inspect failed' };

	let labels = (inf.Config && inf.Config.Labels) || {};
	let files = labels['com.docker.compose.project.config_files'] || '';
	let svc = labels['com.docker.compose.service'] || '';

	if (files != '' && svc != '') {
		let fs_list = split(files, ',');
		let fl = [];
		for (let i = 0; i < length(fs_list); i++) {
			let f = trim(fs_list[i]);
			if (f != '')
				push(fl, '-f ' + shquote(f));
		}
		let base = 'docker compose ' + joinstr(fl, ' ');
		let r1 = run(base + ' pull ' + shquote(svc), 480);
		if (r1.rc != 0)
			return { ok: false, output: '[pull]\n' + r1.output };
		let r2 = run(base + ' up -d --no-deps ' + shquote(svc), 180);
		return { ok: r2.rc == 0, output: '[pull]\n' + r1.output + '\n[up -d]\n' + r2.output };
	}

	// Not compose-managed: pull image, then recreate from inspect.
	let image = inf.Config && inf.Config.Image;
	if (!image)
		return { error: '无法确定镜像名' };
	let r1 = run('docker pull ' + shquote(image), 480);
	if (r1.rc != 0)
		return { ok: false, output: '[pull]\n' + r1.output };

	let host = inf.HostConfig || {};
	let cfg = inf.Config || {};
	let netmode = host.NetworkMode || 'default';
	if (match(netmode, /^container:/))
		return { ok: false, output: '[pull]\n' + r1.output +
			'\n该容器 network_mode=container:<x>,无法安全自动重建,请手动处理' };

	let args = [ 'run', '-d', '--name', shquote(name) ];

	let rp = (host.RestartPolicy && host.RestartPolicy.Name) || '';
	if (rp != '' && rp != 'no')
		push(args, '--restart', shquote(rp));

	if (netmode == 'host' || netmode == 'none')
		push(args, '--network', netmode);
	else if (netmode != 'default' && netmode != 'bridge')
		push(args, '--network', shquote(netmode));

	if (host.Privileged)
		push(args, '--privileged');
	let caps = host.CapAdd || [];
	for (let i = 0; i < length(caps); i++)
		push(args, '--cap-add', shquote(caps[i]));

	if (cfg.Hostname && cfg.Hostname != '')
		push(args, '--hostname', shquote(cfg.Hostname));
	if (cfg.WorkingDir && cfg.WorkingDir != '')
		push(args, '--workdir', shquote(cfg.WorkingDir));
	if (cfg.User && cfg.User != '')
		push(args, '--user', shquote(cfg.User));

	// Port bindings
	let pb = host.PortBindings || {};
	for (let cp in pb) {
		let binds = pb[cp];
		for (let i = 0; i < length(binds); i++) {
			let b = binds[i];
			push(args, '-p', shquote((b.HostIp ? b.HostIp + ':' : '') + b.HostPort + ':' + cp));
		}
	}

	// Mounts
	let mounts = inf.Mounts || [];
	for (let i = 0; i < length(mounts); i++) {
		let m = mounts[i];
		let spec = '';
		if (m.Type == 'bind' || m.Type == 'volume')
			spec = m.Source + ':' + m.Destination + (m.RW === false ? ':ro' : '');
		else if (m.Type == 'tmpfs')
			continue; // docker run --tmpfs handled via --tmpfs; skip for simplicity
		if (spec != '')
			push(args, '-v', shquote(spec));
	}

	// Environment
	let envs = cfg.Env || [];
	for (let i = 0; i < length(envs); i++)
		push(args, '-e', shquote(envs[i]));

	if (cfg.Entrypoint && length(cfg.Entrypoint)) {
		if (type(cfg.Entrypoint) == 'array')
			push(args, '--entrypoint', shquote(joinstr(cfg.Entrypoint, ' ')));
		else
			push(args, '--entrypoint', shquote(cfg.Entrypoint));
	}

	push(args, shquote(image));

	if (cfg.Entrypoint === null || !cfg.Entrypoint) {
		// cmd appended as-is
	}
	if (cfg.Cmd) {
		if (type(cfg.Cmd) == 'array')
			for (let i = 0; i < length(cfg.Cmd); i++)
				push(args, shquote(cfg.Cmd[i]));
	}

	let stop_res = run('docker stop -t 15 ' + shquote(name), 40);
	let rm_res = run('docker rm ' + shquote(name), 30);
	if (rm_res.rc != 0)
		return { ok: false, output: '[pull]\n' + r1.output + '\n[rm]\n' + rm_res.output };
	let r2 = run('docker ' + joinstr(args, ' '), 120);
	return {
		ok: r2.rc == 0,
		output: '[pull]\n' + r1.output + '\n[stop/rm]\n' + stop_res.output + rm_res.output
			+ '\n[run]\n' + r2.output
	};
}

function yaml_str(s) {
	s = '' + s;
	if (match(s, /^[A-Za-z0-9_.\/:@+-]+$/))
		return s;
	return '"' + replace(replace(s, '\\', '\\\\'), '"', '\\"') + '"';
}

function compose_yaml(inf) {
	let cfg = inf.Config || {};
	let host = inf.HostConfig || {};
	let name = replace(inf.Name || '', /^\//, '');
	let lines = [ 'services:' ];
	let svc = name;
	push(lines, '  ' + svc + ':');
	push(lines, '    image: ' + yaml_str(cfg.Image || ''));
	push(lines, '    container_name: ' + yaml_str(name));
	let rp = (host.RestartPolicy && host.RestartPolicy.Name) || '';
	if (rp != '')
		push(lines, '    restart: ' + rp);
	let netmode = host.NetworkMode || '';
	if (netmode == 'host' || netmode == 'none')
		push(lines, '    network_mode: ' + netmode);
	else if (match(netmode, /^container:/))
		push(lines, '    network_mode: ' + yaml_str(netmode));
	if (host.Privileged)
		push(lines, '    privileged: true');
	let pb = host.PortBindings || {};
	let ports = [];
	for (let cp in pb)
		for (let i = 0; i < length(pb[cp]); i++) {
			let b = pb[cp][i];
			push(ports, (b.HostIp && b.HostIp != '' && b.HostIp != '0.0.0.0' ? b.HostIp + ':' : '') + b.HostPort + ':' + cp);
		}
	if (length(ports)) {
		push(lines, '    ports:');
		for (let i = 0; i < length(ports); i++)
			push(lines, '      - ' + yaml_str(ports[i]));
	}
	let mounts = inf.Mounts || [];
	if (length(mounts)) {
		push(lines, '    volumes:');
		for (let i = 0; i < length(mounts); i++) {
			let m = mounts[i];
			if (m.Type == 'bind' || m.Type == 'volume')
				push(lines, '      - ' + yaml_str(m.Source + ':' + m.Destination + (m.RW === false ? ':ro' : '')));
		}
	}
	let envs = cfg.Env || [];
	if (length(envs)) {
		push(lines, '    environment:');
		for (let i = 0; i < length(envs); i++)
			push(lines, '      - ' + yaml_str(envs[i]));
	}
	if (cfg.WorkingDir)
		push(lines, '    working_dir: ' + yaml_str(cfg.WorkingDir));
	if (cfg.User)
		push(lines, '    user: ' + yaml_str(cfg.User));
	// Non-default networks as external
	let nets = {};
	if (inf.NetworkSettings && inf.NetworkSettings.Networks)
		for (let n in inf.NetworkSettings.Networks)
			if (n != 'bridge' && n != 'host' && n != 'none')
				nets[n] = true;
	let net_count = 0;
	for (let n in nets)
		net_count++;
	if (net_count > 0 && netmode != 'host') {
		push(lines, '    networks:');
		for (let n in nets)
			push(lines, '      - ' + yaml_str(n));
		push(lines, '');
		push(lines, 'networks:');
		for (let n in nets) {
			push(lines, '  ' + n + ':');
			push(lines, '    external: true');
		}
	}
	return joinstr(lines, '\n') + '\n';
}

function valid_image_ref(s) {
	return !!match(s, /^[A-Za-z0-9][A-Za-z0-9._\/:@-]{0,255}$/);
}

function valid_network_name(s) {
	return !!match(s, /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/);
}

function list_images() {
	let r = run('docker images --format \'{{json .}}\'', 30);
	if (r.rc != 0)
		return { error: r.output };

	let rows = [];
	let raw = split(r.output, '\n');
	for (let i = 0; i < length(raw); i++) {
		let line = trim(raw[i]);
		if (line == '')
			continue;
		let c = json(line);
		if (!c)
			continue;
		push(rows, {
			repository: c.Repository || '',
			tag: c.Tag || '',
			ref: ((c.Repository && c.Repository != '<none>') ? c.Repository : '<none>') + ':' + (c.Tag || '<none>'),
			id: c.ID || '',
			size: c.Size || '',
			created: c.CreatedSince || ''
		});
	}

	// Which image refs are used by containers (best-effort match by tag or id)
	let used = {};
	let ps = run('docker ps -a --no-trunc --format \'{{json .}}\'', 20);
	if (ps.rc == 0) {
		let lines = split(ps.output, '\n');
		for (let i = 0; i < length(lines); i++) {
			let line = trim(lines[i]);
			if (line == '')
				continue;
			let c = json(line);
			if (c && c.Image) {
				used[c.Image] = 1;
				// docker ps 常省略 :latest — 补一个带 latest 的键用于匹配
				let img = c.Image, last_slash = 0;
				for (let k = 0; k < length(img); k++)
					if (substr(img, k, 1) == '/')
						last_slash = k;
				if (index(substr(img, last_slash), ':') < 0 && index(img, '@') < 0)
					used[img + ':latest'] = 1;
			}
		}
	}
	for (let i = 0; i < length(rows); i++) {
		let r = rows[i];
		r.in_use = !!(used[r.ref] || used[r.id] || used['sha256:' + r.id] || used[r.repository + '@' + r.id]);
	}
	return { images: rows };
}

function image_pull(ref) {
	if (!valid_image_ref(ref))
		return { error: '非法镜像名' };
	let r = run('docker pull ' + shquote(ref), 900);
	r.ok = (r.rc == 0);
	// 识别“已是最新”而不是真的下载了新层
	r.up_to_date = !!match(r.output, /[Uu]p to date|[Aa]lready exists/);
	return r;
}

function image_remove(id, force) {
	if (!match(id, /^[A-Za-z0-9][A-Za-z0-9._\/:@-]{0,255}$/))
		return { error: '非法镜像 ID/名称' };
	let r = run('docker rmi ' + (force ? '-f ' : '') + shquote(id), 120);
	r.ok = (r.rc == 0);
	return r;
}

function image_prune() {
	let r = run('docker image prune -f', 300);
	r.ok = (r.rc == 0);
	return r;
}

function list_networks() {
	let r = run('docker network ls --format \'{{json .}}\'', 20);
	if (r.rc != 0)
		return { error: r.output };
	let rows = [];
	let raw = split(r.output, '\n');
	for (let i = 0; i < length(raw); i++) {
		let line = trim(raw[i]);
		if (line == '')
			continue;
		let c = json(line);
		if (c)
			push(rows, { name: c.Name || '', driver: c.Driver || '' });
	}
	return { networks: rows };
}

function create_container(spec) {
	if (type(spec) != 'object')
		return { error: 'spec must be an object' };
	let image = trim('' + (spec.image || ''));
	if (!valid_image_ref(image))
		return { error: '非法或缺失的镜像名' };

	let args = [ 'run', '-d' ];

	let name = trim('' + (spec.name || ''));
	if (name != '') {
		if (!valid_name(name))
			return { error: '容器名不合法' };
		push(args, '--name', shquote(name));
	}

	let restart = '' + (spec.restart || 'unless-stopped');
	let ok_policy = (restart == 'no' || restart == 'always' || restart == 'unless-stopped' || restart == 'on-failure');
	if (ok_policy) {
		if (restart != 'no')
			push(args, '--restart', restart);
	} else
		return { error: '非法 restart 策略' };

	let network = trim('' + (spec.network || ''));
	if (network != '') {
		if (!valid_network_name(network))
			return { error: '非法网络名' };
		push(args, '--network', network);
	}

	if (spec.privileged)
		push(args, '--privileged');
	let caplist = spec.cap_add;
	if (type(caplist) == 'array')
		for (let i = 0; i < length(caplist); i++) {
			let c = trim('' + caplist[i]);
			if (c != '') {
				if (!match(c, /^[A-Za-z0-9_]+$/))
					return { error: '非法 cap-add: ' + c };
				push(args, '--cap-add', c);
			}
		}

	if (spec.hostname) {
		let h = trim('' + spec.hostname);
		if (h != '') {
			if (!valid_name(h))
				return { error: '非法 hostname' };
			push(args, '--hostname', shquote(h));
		}
	}
	if (spec.user && trim('' + spec.user) != '')
		push(args, '--user', shquote(trim('' + spec.user)));
	if (spec.workdir && trim('' + spec.workdir) != '')
		push(args, '--workdir', shquote(trim('' + spec.workdir)));
	if (spec.entrypoint && trim('' + spec.entrypoint) != '')
		push(args, '--entrypoint', shquote(trim('' + spec.entrypoint)));

	let lists = [
		[ 'ports',   '-p', /^([0-9.]+:)?[0-9]{1,5}(-[0-9]{1,5})?:[0-9]{1,5}(-[0-9]{1,5})?(\/(tcp|udp))?$/ ],
		[ 'volumes', '-v', null ],
		[ 'env',     '-e', null ]
	];
	for (let i = 0; i < length(lists); i++) {
		let key = lists[i][0], flag = lists[i][1], re = lists[i][2];
		let arr = spec[key];
		if (type(arr) != 'array')
			continue;
		for (let j = 0; j < length(arr); j++) {
			let v = trim('' + arr[j]);
			if (v == '')
				continue;
			if (re && !match(v, re))
				return { error: '格式不合法: ' + v };
			push(args, flag, shquote(v));
		}
	}

	push(args, shquote(image));

	// Raw command line appended verbatim (ran through sh -c anyway);
	// the page is an admin-only docker CLI, this is intentional.
	let cmd = trim('' + (spec.command || ''));
	let cmdline = 'docker ' + joinstr(args, ' ') + (cmd != '' ? ' ' + cmd : '');

	let r = run(cmdline, 300);
	r.ok = (r.rc == 0);
	return r;
}

function export_container(name) {
	if (!valid_name(name))
		return { error: 'invalid container name' };
	let r = run('docker inspect ' + shquote(name), 20);
	if (r.rc != 0)
		return { error: r.output };
	let inf = null;
	try { inf = json(r.output)[0]; } catch (e) {}
	return {
		inspect: r.output,
		compose: inf ? compose_yaml(inf) : '(解析 inspect 失败)'
	};
}

function uci_get(key) {
	let r = run('uci -q get ' + key, 10);
	return (r.rc == 0) ? trim(r.output) : '';
}

function uci_get_list(key) {
	let out = [];
	let r = run('uci -q get ' + key, 10);
	if (r.rc != 0)
		return out;
	let parts = split(trim(r.output), /[ 	
]+/);
	for (let i = 0; i < length(parts); i++)
		if (parts[i] != '')
			push(out, parts[i]);
	return out;
}

function uci_set(key, value) {
	run('uci set dockerd.' + key + '=' + shquote(value), 10);
}

function uci_set_list(key, arr) {
	run('uci -q delete dockerd.' + key, 10);
	for (let i = 0; i < length(arr); i++)
		if (arr[i] != '')
			run('uci add_list dockerd.' + key + '=' + shquote(arr[i]), 10);
}

function contains(arr, v) {
	for (let i = 0; i < length(arr); i++)
		if (arr[i] == v) return true;
	return false;
}

function dockerd_config_get() {
	return {
		data_root: uci_get('dockerd.globals.data_root'),
		bip: uci_get('dockerd.globals.bip'),
		log_level: uci_get('dockerd.globals.log_level') || 'warn',
		storage_driver: uci_get('dockerd.globals.storage_driver'),
		registry_mirrors: uci_get_list('dockerd.globals.registry_mirrors'),
		hosts: uci_get_list('dockerd.globals.hosts'),
		dns: uci_get_list('dockerd.globals.dns'),
		iptables: uci_get('dockerd.globals.iptables') == '1',
		ip6tables: uci_get('dockerd.globals.ip6tables') == '1'
	};
}

function valid_hostref(h) {
	return !!match(h, /^(unix|npipe|tcp|tcp6):\/\/[A-Za-z0-9._:\[\]\/-]*$/);
}

function dockerd_config_set(cfg) {
	if (type(cfg) != 'object')
		return { error: 'spec must be an object' };

	let dr = trim('' + (cfg.data_root || ''));
	if (!match(dr, /^\/[A-Za-z0-9._\/-]*$/))
		return { error: 'data_root 必须是绝对路径,例如 /opt/docker' };
	let chk = run('[ -d ' + shquote(dr) + ' ] && echo ok', 5);
	if (trim(chk.output) != 'ok')
		return { error: '目录不存在: ' + dr };

	let bip = trim('' + (cfg.bip || ''));
	if (bip != '' && !match(bip, /^([0-9]{1,3}\.){3}[0-9]{1,3}\/[0-9]{1,2}$/))
		return { error: 'bip 格式应为 x.x.x.x/xx,例如 172.17.0.1/16' };

	let ll = '' + (cfg.log_level || 'warn');
	if (!contains(['debug', 'info', 'warn', 'error', 'fatal'], ll))
		return { error: '非法日志级别: ' + ll };

	let sd = trim('' + (cfg.storage_driver || ''));
	if (sd != '' && !contains(['overlay2', 'fuse-overlayfs', 'vfs', 'btrfs', 'zfs'], sd))
		return { error: '非法存储驱动: ' + sd };

	let mirrors = cfg.registry_mirrors;
	if (type(mirrors) != 'array') mirrors = [];
	for (let i = 0; i < length(mirrors); i++) {
		let m = trim('' + mirrors[i]);
		if (m == '') continue;
		if (!match(m, /^https?:\/\/[A-Za-z0-9._:~\/-]+$/))
			return { error: '非法镜像地址: ' + m };
		mirrors[i] = m;
	}

	let hosts = cfg.hosts;
	if (type(hosts) != 'array') hosts = [];
	for (let i = 0; i < length(hosts); i++) {
		let h = trim('' + hosts[i]);
		if (h == '') continue;
		if (!valid_hostref(h))
			return { error: '非法 hosts 项: ' + h };
		hosts[i] = h;
	}

	let dns = cfg.dns;
	if (type(dns) != 'array') dns = [];
	for (let i = 0; i < length(dns); i++) {
		let d = trim('' + dns[i]);
		if (d == '') continue;
		if (!match(d, /^(\d{1,3}\.){3}\d{1,3}$/) && !match(d, /^[0-9a-fA-F:]+$/))
			return { error: '非法 DNS: ' + d };
		dns[i] = d;
	}

	uci_set('globals.data_root', dr);
	if (bip != '') uci_set('globals.bip', bip);
	else run('uci -q delete dockerd.globals.bip', 10);
	uci_set('globals.log_level', ll);
	if (sd != '') uci_set('globals.storage_driver', sd);
	else run('uci -q delete dockerd.globals.storage_driver', 10);
	uci_set_list('globals.registry_mirrors', mirrors);
	uci_set_list('globals.hosts', hosts);
	uci_set_list('globals.dns', dns);
	uci_set('globals.iptables', cfg.iptables ? '1' : '0');
	uci_set('globals.ip6tables', cfg.ip6tables ? '1' : '0');
	run('uci commit dockerd', 10);
	return { ok: true };
}

function console_start(name, cmd, port, uid, tls) {
	if (!valid_name(name))
		return { error: 'invalid container name' };
	let c = trim('' + (cmd || '/bin/sh'));
	if (!match(c, /^[A-Za-z0-9._\/-]+$/))
		return { error: '命令仅允许单个可执行文件路径,例如 /bin/sh、/bin/bash' };
	let pnum = int(port) || 7682;
	if (pnum < 1024 || pnum > 65535)
		return { error: '端口需在 1024-65535 之间' };

	// 清理同端口旧 ttyd
	let cleanup = 'for pid in $(pgrep -f "ttyd.*-p ' + pnum + ' " 2>/dev/null); do kill $pid 2>/dev/null; done; sleep 1';
	run(cleanup, 5);

	let uid_s = trim('' + (uid || ''));
	let uid_part = (uid_s != '') ? ' -u ' + shquote(uid_s) : '';
	let tls_flags = tls ? ' --ssl --ssl-cert /etc/uhttpd.crt --ssl-key /etc/uhttpd.key' : '';
	let cmdline = 'nohup ttyd -q -d 2 --once --writable -p ' + pnum + tls_flags
		+ ' docker -H unix:///var/run/docker.sock exec -it' + uid_part
		+ ' ' + shquote(name) + ' ' + shquote(c)
		+ ' </dev/null >/tmp/dockermort-ttyd-' + pnum + '.log 2>&1 &';
	let r = run(cmdline, 8);

	// 等待并验证端口可访问(busybox sleep 不支持小数,用循环+sleep 1)
	let scheme = tls ? 'https' : 'http';
	let chk = run(
		'url=' + shquote(scheme + '://127.0.0.1:' + pnum + '/') + ';'
		+ ' for i in $(seq 1 12); do'
		+ '   code=$(curl -sk -m 1 -o /dev/null -w "%{http_code}" "$url");'
		+ '   case "$code" in 200|301|302|403) echo ready; exit 0;; esac;'
		+ '   sleep 1;'
		+ ' done; echo timeout',
		15);
	let out = trim(chk.output || '');
	if (index(out, 'ready') >= 0)
		return { ok: true, port: pnum, tls: !!tls };
	return { ok: false, error: 'ttyd 启动后端口未就绪(probe=' + out + '),详见 /tmp/dockermort-ttyd-' + pnum + '.log', rc: r.rc };
}

function dockerd_status() {
	// dockerd running?
	let r = run('pidof dockerd >/dev/null && echo 1 || echo 0', 10);
	let running = trim(r.output) == '1';

	// server version
	let v = run('docker version --format {{.Server.Version}} 2>/dev/null || docker version --format \'{{.Server.Version}}\'', 15);
	let version = trim(v.output);

	// auto-start: /etc/rc.d/S??dockerd symlink present?
	let a = run('/etc/init.d/dockerd enabled && echo 1 || echo 0', 10);
	let auto_start = trim(a.output) == '1';

	// uci data_root
	let data_root = '';
	try {
		const uci = require('uci');
		let cur = uci.cursor();
		cur.load('dockerd');
		data_root = cur.get('dockerd', 'globals', 'data_root') || '';
	} catch (e) {}

	// server version + daemon info + registry config
	let server = null;
	let cpus = 0, mem_total = 0, root_dir = '', mirrors = [], registry = '';
	let ver = run("docker version --format '{{json .Server}}'", 15);
	try {
		if (ver.rc == 0 && trim(ver.output) != '')
			server = json(trim(ver.output));
	} catch (e) {}
	let info = run("docker info --format '{{json .}}'", 15);
	try {
		if (info.rc == 0 && trim(info.output) != '') {
			let d = json(trim(info.output));
			cpus = d.NCPU || 0;
			mem_total = d.MemTotal || 0;
			root_dir = d.DockerRootDir || '';
			if (d.RegistryConfig) {
				if (d.RegistryConfig.Mirrors)
					mirrors = d.RegistryConfig.Mirrors;
				if (d.RegistryConfig.IndexConfigs) {
					if (d.RegistryConfig.IndexConfigs['docker.io'])
						registry = 'https://index.docker.io/v1/';
					else
						for (let k in d.RegistryConfig.IndexConfigs) {
							registry = 'https://' + k + '/v1/';
							break;
						}
				}
			}
		}
	} catch (e) {}
	// free space on root dir (bytes)
	let free_b = 0;
	if (root_dir != '') {
		let dfr = run('df -k ' + shquote(root_dir) + ' 2>/dev/null | tail -1', 10);
		let parts = split(trim(dfr.output), /[ \t]+/);
		if (length(parts) >= 4)
			free_b = (int(parts[3]) || 0) * 1024;
	}

	// docker0 bridge state
	let lnk = run('ip link show docker0 2>&1', 10);
	let link = lnk.output || '';
	let has_bridge = index(link, 'docker0') >= 0 && index(link, 'does not exist') < 0;
	let carrier = index(link, 'NO-CARRIER') < 0;
	let addr_r = run('ip -4 addr show dev docker0 2>/dev/null', 10);
	let addr = '';
	let m = match(addr_r.output || '', /inet ([0-9.]+\/[0-9]+)/);
	if (m)
		addr = m[1];
	// 空桥(没有任何容器)天然 NO-CARRIER + state DOWN,这是正常的,
	// 判定标准:有 IPv4 地址就算可用,载波只是附加信息
	let up = (addr != '');
	let veth_r = run('ip -o link show master docker0 2>/dev/null | wc -l', 10);
	let veths = int(trim(veth_r.output)) || 0;

	return {
		running: running,
		version: version,
		server: server,
		cpus: cpus,
		mem_total: mem_total,
		root_dir: root_dir,
		root_free: free_b,
		mirrors: mirrors,
		registry: registry,
		auto_start: !!auto_start,
		data_root: data_root,
		docker0: {
			present: has_bridge,
			up: up,
			carrier: carrier,
			addr: addr,
			veths: veths
		}
	};
}

function docker0_fix() {
	let st_before = dockerd_status().docker0;
	let steps = [];

	if (!st_before.present)
		return { ok: false, error: 'docker0 不存在(netifd 未创建该桥)。需要重跑 dockerd 让它重建,或检查 /etc/config/network 中 docker0 的 bridge_empty/force_link 配置。', before: st_before };

	// re-add 172.17.0.1/16 if missing
	if (st_before.addr == '') {
		let r = run('ip addr add 172.17.0.1/16 dev docker0', 10);
		steps.push('addr add 172.17.0.1/16 dev docker0 -> rc=' + r.rc + (trim(r.output) ? ' (' + trim(r.output) + ')' : ''));
	} else {
		steps.push('addr already present: ' + st_before.addr);
	}
	let r2 = run('ip link set docker0 up', 10);
	steps.push('link set up -> rc=' + r2.rc + (trim(r2.output) ? ' (' + trim(r2.output) + ')' : ''));

	return {
		ok: true,
		steps: steps,
		before: st_before,
		after: dockerd_status().docker0
	};
}

function set_auto_start(enabled) {
	let want = !!enabled;
	let cur = trim(run('/etc/init.d/dockerd enabled && echo 1 || echo 0', 10).output) == '1';
	if (cur == want)
		return { ok: true, changed: false, auto_start: cur };
	let r = run('/etc/init.d/dockerd ' + (want ? 'enable' : 'disable'), 15);
	let now = trim(run('/etc/init.d/dockerd enabled && echo 1 || echo 0', 10).output) == '1';
	return { ok: r.rc == 0 && now == want, changed: now != cur, auto_start: now, output: r.output };
}

function networks_health() {
	let r = run('docker network ls --format \'{{json .}}\'', 20);
	if (r.rc != 0)
		return { error: r.output };
	let out = [];
	let lines = split(r.output, '\n');
	for (let i = 0; i < length(lines); i++) {
		let line = trim(lines[i]);
		if (line == '')
			continue;
		let net = json(line);
		if (!net)
			continue;

		let item = {
			name: net.Name,
			driver: net.Driver || '',
			id: '',
			bridge: '',
			up: null,
			carrier: null,
			addr: '',
			containers: 0,
			subnet: ''
		};

		// detailed inspect for container count + subnet
		let ins = run('docker network inspect ' + shquote(net.Name), 10);
		try {
			let arr = json(ins.output);
			if (arr && length(arr)) {
				let d = arr[0];
				item.id = (d.Id || '');
				if (d.IPAM && d.IPAM.Config) {
					let cfgs = d.IPAM.Config;
					for (let k = 0; k < length(cfgs); k++)
						if (cfgs[k].Subnet)
							item.subnet = cfgs[k].Subnet;
				}
				if (d.Containers) {
					let n = 0;
					for (let key in d.Containers)
						n++;
					item.containers = n;
				}
			}
		} catch (e) {}

		// bridge device name: default -> docker0; null -> none; else br-<id12>
		if (net.Name == 'bridge')
			item.bridge = 'docker0';
		else if (net.Driver == 'bridge' && item.id != '')
			item.bridge = 'br-' + substr(item.id, 0, 12);
		// host/none have no bridge device

		if (item.bridge != '') {
			let lnk = run('ip link show ' + shquote(item.bridge) + ' 2>&1', 10);
			let l = lnk.output || '';
			item.up = index(l, 'state UP') >= 0;
			item.carrier = index(l, 'NO-CARRIER') < 0;
			let addr_r = run('ip -4 -o addr show dev ' + shquote(item.bridge) + ' 2>/dev/null', 10);
			let m = match(addr_r.output || '', /inet ([0-9.]+\/[0-9]+)/);
			if (m)
				item.addr = m[1];
		}

		push(out, item);
	}
	return { networks: out };
}

function used_volume_names() {
	let used = {};
	let ps = run("docker ps -a --format '{{.Names}}'", 20);
	if (ps.rc != 0)
		return used;
	let names = [];
	let raw = split(ps.output, '
');
	for (let i = 0; i < length(raw); i++) {
		let n = trim(raw[i]);
		if (n != '')
			push(names, shquote(n));
	}
	if (length(names) == 0)
		return used;
	let ins = run('docker inspect ' + joinstr(names, ' '), 60);
	try {
		let arr = json(ins.output);
		if (arr) {
			for (let i = 0; i < length(arr); i++) {
				let mounts = arr[i].Mounts || [];
				for (let j = 0; j < length(mounts); j++) {
					if (mounts[j].Type == 'volume' && mounts[j].Name)
						used[mounts[j].Name] = 1;
				}
			}
		}
	} catch (e) {}
	return used;
}

function list_volumes() {
	let r = run('docker volume ls --format \'{{json .}}\'', 20);
	if (r.rc != 0)
		return { error: r.output };
	let used = used_volume_names();
	let rows = [];
	let raw = split(r.output, '\n');
	for (let i = 0; i < length(raw); i++) {
		let line = trim(raw[i]);
		if (line == '')
			continue;
		let c = json(line);
		if (c)
			push(rows, {
				name: c.Name || '',
				driver: c.Driver || '',
				scope: c.Scope || '',
				mountpoint: c.Mountpoint || '',
			in_use: (c.Name && used[c.Name]) ? true : false
			});
	}
	return { volumes: rows };
}

function remove_volume(name, force) {
	if (!valid_name(name))
		return { error: '非法 volume 名' };
	let r = run('docker volume rm ' + (force ? '-f ' : '') + shquote(name), 30);
	r.ok = (r.rc == 0);
	return r;
}

function events() {
	// 回看最近 24h 的 docker 事件(JSON Lines,截取末尾 200 条)
	let r = run("T=$(date +%s); SINCE=$((T - 86400)); docker events --since $SINCE --until $T --filter type=container --filter type=image --filter type=network --filter type=volume --format '{{json .}}' | grep -v exec_ | tail -n 100", 30);
	if (r.rc != 0)
		return { error: r.output };
	let rows = [];
	let raw = split(r.output, '\n');
	for (let i = 0; i < length(raw); i++) {
		let line = trim(raw[i]);
		if (line == '')
			continue;
		try {
			let c = json(line);
			if (!c)
				continue;
			let action = '' + (c.Action || '');
			if (index(action, 'exec_') == 0)
				continue;
			let actor = '';
			if (c.Actor && c.Actor.Attributes)
				actor = c.Actor.Attributes.name || c.Actor.Attributes.image || c.Actor.Attributes['com.docker.compose.service'] || '';
			push(rows, {
				time: c.time || 0,
				type: c.Type || '',
				action: action,
				actor: actor
			});
		} catch (e) {}
	}
	while (length(rows) > 100)
		shift(rows);
	// 最新的在前
	let out = [];
	for (let i = length(rows) - 1; i >= 0; i--)
		push(out, rows[i]);
	return { events: out };
}

function dockerd_action(action) {
	if (action != 'restart' && action != 'stop' && action != 'start')
		return { error: 'invalid action' };
	let r = run('/etc/init.d/dockerd ' + action, 120);
	return { ok: r.rc == 0, output: r.output, rc: r.rc };
}

return {
	dockermort: {
		list:    { call: function() { return list_containers(); } },
		action:  { args: { name: '', action: '' },
		           call: function(req) { return container_action(req.args.name, req.args.action); } },
		logs:    { args: { name: '', tail: '' },
		           call: function(req) { return container_logs(req.args.name, req.args.tail); } },
		exec:    { args: { cmd: '' },
		           call: function(req) { return exec_command(req.args.cmd); } },
		update:  { args: { name: '' },
		           call: function(req) { return update_container(req.args.name); } },
		export:  { args: { name: '' },
		           call: function(req) { return export_container(req.args.name); } },
		images:  { call: function() { return list_images(); } },
		image_pull: { args: { ref: '' },
		           call: function(req) { return image_pull(req.args.ref); } },
		image_remove: { args: { id: '', force: false },
		           call: function(req) { return image_remove(req.args.id, req.args.force); } },
		image_prune: { call: function() { return image_prune(); } },
		networks: { call: function() { return list_networks(); } },
		create:  { args: { spec: {} },
		           call: function(req) { return create_container(req.args.spec); } },
		status:  { call: function() { return dockerd_status(); } },
		networks_health: { call: function() { return networks_health(); } },
		volumes: { call: function() { return list_volumes(); } },
		volume_remove: { args: { name: '', force: false },
		           call: function(req) { return remove_volume(req.args.name, req.args.force); } },
		events:  { call: function() { return events(); } },
		docker0_fix: { call: function() { return docker0_fix(); } },
		set_auto_start: { args: { enabled: false },
		           call: function(req) { return set_auto_start(req.args.enabled); } },
		dockerd_action: { args: { action: '' },
		           call: function(req) { return dockerd_action(req.args.action); } },
		config_get: { call: function() { return dockerd_config_get(); } },
		config_set: { args: { cfg: {} },
		           call: function(req) { return dockerd_config_set(req.args.cfg); } },
		console_start: { args: { name: '', cmd: '', port: 0, uid: '', tls: false },
		           call: function(req) { return console_start(req.args.name, req.args.cmd, req.args.port, req.args.uid, req.args.tls); } }
	}
};
