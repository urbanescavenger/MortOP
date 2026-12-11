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

function ipv4_to_int(ip) {
	if (!match(ip, /^[0-9]{1,3}(\.[0-9]{1,3}){3}$/)) return -1;
	let parts = split(ip, '.');
	let n = 0;
	for (let i = 0; i < 4; i++) {
		let o = int(parts[i]);
		if (o > 255) return -1;
		n = n * 256 + o;
	}
	return n;
}

function pow2(n) { let r = 1; for (let i = 0; i < n; i++) r = r * 2; return r; }

function cidr_range(cidr) {
	let m = match(cidr, /^([0-9]{1,3}(\.[0-9]{1,3}){3})\/([0-9]{1,2})$/);
	if (!m) return null;
	let bits = int(m[3]);
	if (bits > 32) return null;
	let base = ipv4_to_int(m[1]);
	if (base < 0) return null;
	let size = pow2(32 - bits);
	let start = base - (base % size);
	return [start, start + size - 1];
}

function ranges_overlap(a, b) { return a[0] <= b[1] && b[0] <= a[1]; }

function container_stats_map() {
	// name -> { cpu, mem, memperc, net }
	let m = {};
	let r = run("docker stats --no-stream --format '{{json .}}'", 45);
	if (r.rc != 0) return m;
	let lines = split(trim(r.output), '
');
	for (let i = 0; i < length(lines); i++) {
		let line = trim(lines[i]);
		if (line == '') continue;
		try {
			let s = json(line);
			if (s && s.Name)
				m[s.Name] = { cpu: s.CPUPerc || '', mem: s.MemUsage || '', mem_perc: s.MemPerc || '', net: s.NetIO || '' };
		} catch (e) {}
	}
	return m;
}

function strip_tag(ref) {
	let s = '' + (ref || '');
	let at = index(s, '@');
	if (at >= 0) s = substr(s, 0, at);
	let i = length(s) - 1;
	while (i > 0) {
		let c = substr(s, i, 1);
		if (c == '/') break;
		if (c == ':') return substr(s, 0, i);
		i--;
	}
	return s;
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

	let stats = container_stats_map();
	let out = [];
	for (let i = 0; i < length(rows); i++) {
		let r = rows[i];
		let inf = byname[r.Names] || {};
		let cfg = inf.Config || {};
		let host = inf.HostConfig || {};
		let labels = cfg.Labels || {};
		let net_ips = '';
		try {
			let nws = (inf.NetworkSettings && inf.NetworkSettings.Networks) || {};
			let parts = [];
			for (let k in nws) {
				let a = nws[k] && nws[k].IPAddress;
				if (a) push(parts, k + ' ' + a);
			}
			net_ips = joinstr(parts, ', ');
		} catch (e) {}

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
			restart: (host.RestartPolicy && host.RestartPolicy.Name) || '',
			stats: stats[r.Names] || null,
			net_ips: net_ips
		});
	}
	return { containers: out };
}

// ucode 不会提升函数声明：被调用的函数必须在调用点之前定义，
// 否则运行到该分支会报 "access to undeclared variable"（删除按钮曾因此失效）。
function container_remove(name) {
	if (!valid_name(name))
		return { error: 'invalid container name' };

	// 若删的是 _old 容器，顺带清理同 repo 的 rollback-* tag
	let repo = '';
	if (match(name, /_old$/)) {
		let r0 = run('docker inspect --format "{{.Config.Image}}" ' + shquote(name), 10);
		repo = strip_tag(trim(r0.output));
	}
	// dockerd 29 的 `docker rm -f` 对不存在的容器也返回 0，不能只看 rc：
	// 先确认存在，删后再 inspect 一次确认真的没了。
	let pre = run('docker inspect --format x ' + shquote(name), 10);
	if (pre.rc != 0)
		return { ok: false, output: '容器不存在: ' + name, rc: 1 };
	let r = run('docker rm -f ' + shquote(name), 30);
	let post = run('docker inspect --format x ' + shquote(name), 10);
	if (post.rc == 0)
		return { ok: false, output: trim(r.output) || '删除后容器仍然存在', rc: 1 };

	let removed_tags = [];
	if (repo != '') {
		let t = run('docker images --format "{{.Repository}}:{{.Tag}}" ' + shquote(repo), 15);
		let lines = split(trim(t.output), '\n');
		for (let i = 0; i < length(lines); i++) {
			let tag = trim(lines[i]);
			if (match(tag, /:rollback-[0-9]{8}-[0-9]{6}$/)) {
				let rr = run('docker rmi ' + shquote(tag), 30);
				push(removed_tags, { tag: tag, ok: rr.rc == 0 });
			}
		}
	}
	return { ok: true, output: r.output, rc: 0, removed_tags: removed_tags };
}

function container_action(name, action) {
	if (!valid_name(name))
		return { error: 'invalid container name' };
	if (action == 'remove')
		return container_remove(name);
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

function recreate_cmd(inf, new_name) {
	let host = inf.HostConfig || {};
	let cfg = inf.Config || {};
	let netmode = host.NetworkMode || 'default';
	if (match(netmode, /^container:/))
		return { rc: -1, output: 'network_mode=container:<x> 无法自动重建' };

	let args = [ 'run', '-d', '--name', shquote(new_name) ];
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
	if (host.ReadonlyRootfs)
		push(args, '--read-only');
	if (cfg.Hostname && cfg.Hostname != '')
		push(args, '--hostname', shquote(cfg.Hostname));
	if (cfg.WorkingDir && cfg.WorkingDir != '')
		push(args, '--workdir', shquote(cfg.WorkingDir));
	if (cfg.User && cfg.User != '')
		push(args, '--user', shquote(cfg.User));

	let pb = host.PortBindings || {};
	for (let cp in pb) {
		let binds = pb[cp];
		for (let i = 0; i < length(binds); i++) {
			let b = binds[i];
			push(args, '-p', shquote((b.HostIp ? b.HostIp + ':' : '') + b.HostPort + ':' + cp));
		}
	}

	let mounts = inf.Mounts || [];
	for (let i = 0; i < length(mounts); i++) {
		let m = mounts[i];
		let spec = '';
		if (m.Type == 'bind' || m.Type == 'volume')
			spec = m.Source + ':' + m.Destination + (m.RW === false ? ':ro' : '');
		else if (m.Type == 'tmpfs')
			continue;
		if (spec != '')
			push(args, '-v', shquote(spec));
	}

	let envs = cfg.Env || [];
	for (let i = 0; i < length(envs); i++)
		push(args, '-e', shquote(envs[i]));

	if (cfg.Entrypoint && length(cfg.Entrypoint)) {
		if (type(cfg.Entrypoint) == 'array')
			push(args, '--entrypoint', shquote(joinstr(cfg.Entrypoint, ' ')));
		else
			push(args, '--entrypoint', shquote(cfg.Entrypoint));
	}
	push(args, shquote(cfg.Image));
	if (cfg.Cmd) {
		if (type(cfg.Cmd) == 'array')
			for (let i = 0; i < length(cfg.Cmd); i++)
				push(args, shquote(cfg.Cmd[i]));
	}
	return 'docker ' + joinstr(args, ' ');
}

function recreate_from_inspect(inf, new_name) {
	return run(recreate_cmd(inf, new_name), 120);
}

function ts_stamp() {
	let r = run('date +%Y%m%d-%H%M%S', 5);
	return trim(r.output);
}

// ---- 升级任务（异步） -------------------------------------------------
// 大镜像 pull 动辄几分钟，远超 rpcd/LuCI 的单次 RPC 超时，因此升级放到后台
// 脚本里执行（/tmp/dockermort-jobs/<任务>/），RPC 只负责启动和查询状态。

const JOB_ROOT = '/tmp/dockermort-jobs';

function job_dir(id) {
	if (type(id) != 'string' || !match(id, /^[0-9]{8}-[0-9]{6}-[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/))
		return null;
	return JOB_ROOT + '/' + id;
}

function write_file(p, s) {
	let f = fs.open(p, 'w');
	if (!f)
		return false;
	f.write(s);
	f.close();
	return true;
}

function read_file(p) {
	let f = fs.open(p, 'r');
	if (!f)
		return '';
	let s = f.read('all') || '';
	f.close();
	return s;
}

function parse_kv(s) {
	let out = {};
	let lines = split(trim('' + s), '\n');
	for (let i = 0; i < length(lines); i++) {
		let ln = lines[i];
		let eq = index(ln, '=');
		if (eq > 0)
			out[substr(ln, 0, eq)] = substr(ln, eq + 1);
	}
	return out;
}

// 同一容器的升级任务已在跑就直接复用，避免重复拉取
function find_running_job(name) {
	let r = run('for d in ' + JOB_ROOT + '/*-' + name + '; do ' +
		'[ -f "$d/state" ] && [ "$(cat "$d/state" 2>/dev/null)" = running ] && ' +
		'p=$(cat "$d/pid" 2>/dev/null) && [ -n "$p" ] && kill -0 "$p" 2>/dev/null && ' +
		'basename "$d" && break; ' +
		'done', 10);
	return trim(r.output);
}

function update_start(name) {
	if (!valid_name(name))
		return { error: 'invalid container name' };
	let running_job = find_running_job(name);
	if (running_job != '')
		return { ok: true, job: running_job, reused: true, role: '' };
	let inf = inspect_one(name);
	if (!inf)
		return { error: 'inspect failed' };

	let labels = (inf.Config && inf.Config.Labels) || {};
	let img = (inf.Config && inf.Config.Image) || '';
	let repo = strip_tag(img);
	// 容器实际运行的镜像 ID；pull 后 tag 会指向新镜像，回滚 tag 必须按 ID 打
	let old_id = inf.Image || '';

	let files = labels['com.docker.compose.project.config_files'] || '';
	let svc = labels['com.docker.compose.service'] || '';
	let is_compose = (files != '' && svc != '');

	// 非 compose 需要留底容器名，先检查再拉取，避免白等半天
	let old_name = name + '_old';
	if (!is_compose) {
		let chk = run('docker inspect --format x ' + shquote(old_name) + ' 2>&1', 10);
		if (chk.rc == 0)
			return { ok: false, output: '已存在容器 ' + old_name + ',请先处理它再升级。' };
	}

	let base = '';
	if (is_compose) {
		let fl = [];
		let fs_list = split(files, ',');
		for (let i = 0; i < length(fs_list); i++) {
			let f = trim(fs_list[i]);
			if (f != '') push(fl, '-f ' + shquote(f));
		}
		base = 'docker compose ' + joinstr(fl, ' ');
	}
	if (!is_compose && img == '')
		return { ok: false, output: '无法从容器确定镜像名' };

	let can_tag = (repo != '' && index(img, 'sha256:') < 0 && old_id != '');
	let rb_tag = can_tag ? (repo + ':rollback-' + ts_stamp()) : '';

	let job = ts_stamp() + '-' + name;
	let jd = job_dir(job);
	if (!jd)
		return { error: '无法生成任务 ID' };

	run('mkdir -p ' + shquote(jd) + ' && ' +
	    'find ' + shquote(JOB_ROOT) + ' -mindepth 1 -maxdepth 1 -type d -mtime +1 -exec rm -rf {} + 2>/dev/null', 15);

	// 后台脚本：先 pull；失败立即结束（不打 tag、不动容器）；成功后判断是否有新镜像，
	// 有新镜像才打回滚 tag 并重建。
	let sc = '#!/bin/sh\n';
	sc += 'J=' + shquote(jd) + '\n';
	sc += 'L="$J/log"\n';
	sc += 'echo $$ > "$J/pid"\n';
	sc += 'finish() { printf \'%s\\n\' "$1" > "$J/state"; exit "$2"; }\n';
	sc += 'say() { echo "== $* ==" >> "$L"; printf \'%s\\n\' "$*" > "$J/stage"; }\n';
	sc += 'say pull\n';
	sc += (is_compose ? (base + ' pull ' + shquote(svc))
	                  : ('docker pull ' + shquote(img))) + ' >>"$L" 2>&1 || finish pull_fail 1\n';
	sc += 'NEW=$(docker image inspect --format \'{{.Id}}\' ' + shquote(img) + ' 2>/dev/null)\n';
	sc += 'if [ "$NEW" = ' + shquote(old_id) + ' ]; then printf 1 > "$J/uptodate"; finish ok 0; fi\n';
	if (can_tag) {
		sc += 'say tag\n';
		sc += 'docker tag ' + shquote(old_id) + ' ' + shquote(rb_tag) + ' >>"$L" 2>&1 || finish tag_fail 1\n';
		sc += 'printf \'%s\\n\' ' + shquote(rb_tag) + ' > "$J/rb_tag"\n';
	}
	if (is_compose) {
		sc += 'say up\n';
		sc += base + ' up -d --no-deps ' + shquote(svc) + ' >>"$L" 2>&1 || finish up_fail 1\n';
	} else {
		sc += 'say stop\n';
		sc += 'docker stop -t 15 ' + shquote(name) + ' >>"$L" 2>&1\n';
		sc += 'say rename\n';
		sc += 'docker rename ' + shquote(name) + ' ' + shquote(old_name) + ' >>"$L" 2>&1 || ' +
		      '{ docker start ' + shquote(name) + ' >>"$L" 2>&1; finish rename_fail 1; }\n';
		sc += 'say run\n';
		sc += recreate_cmd(inf, name) + ' >>"$L" 2>&1 || finish run_fail 1\n';
	}
	sc += 'finish ok 0\n';

	write_file(jd + '/meta',
		'role=' + (is_compose ? 'compose' : 'docker') + '\n' +
		'name=' + name + '\n' +
		'img=' + img + '\n' +
		'old_name=' + (is_compose ? '' : old_name) + '\n' +
		'base=' + base + '\n');
	write_file(jd + '/state', 'running\n');
	if (!write_file(jd + '/run.sh', sc))
		return { ok: false, output: '无法写入升级脚本' };

	// setsid 让任务自成进程组，中断时可以整组杀干净（含 docker compose pull 子进程）
	let launch = '(if command -v setsid >/dev/null 2>&1; then setsid ' + SHELL + ' ' + shquote(jd + '/run.sh') + ' >' + shquote(jd + '/log') + ' 2>&1 </dev/null & ' +
		'else nohup ' + SHELL + ' ' + shquote(jd + '/run.sh') + ' >' + shquote(jd + '/log') + ' 2>&1 </dev/null & fi)';
	let lr = run(launch, 10);
	if (lr.rc != 0)
		return { ok: false, output: '无法启动升级任务:\n' + lr.output };

	return {
		ok: true, job: job, role: is_compose ? 'compose' : 'docker',
		// 兼容未刷新的旧版前端：至少不要让结果框空白
		note: '升级任务已在后台执行(' + job + ');刷新页面后可查看实时进度。'
	};
}

function update_status(job) {
	let jd = job_dir(job);
	if (!jd)
		return { error: 'invalid job id' };
	let state = trim(read_file(jd + '/state'));
	if (state == '')
		return { error: '任务不存在或已过期' };

	// 进程已不在但状态还是 running（例如重启了 rpcd），标记为中断
	if (state == 'running') {
		let pid = int(trim(read_file(jd + '/pid')));
		if (pid > 0) {
			let alr = run('kill -0 ' + pid + ' 2>/dev/null', 5);
			if (alr.rc != 0)
				state = 'stale_fail';
		}
	}

	let meta = parse_kv(read_file(jd + '/meta'));
	let tag = trim(read_file(jd + '/rb_tag'));
	let uptodate = trim(read_file(jd + '/uptodate')) == '1';
	let lr = run('tail -c 6000 ' + shquote(jd + '/log') + ' 2>/dev/null', 10);

	let out = lr.output || '';
	// 当前阶段由脚本写进 stage 文件；老任务没有该文件时从日志尾部兜底推断
	let stage = trim(read_file(jd + '/stage'));
	if (stage == '') {
		let out_lines = split(out, '\n');
		for (let i = 0; i < length(out_lines); i++) {
			let mm = match(trim(out_lines[i]), /^== ([a-z_]+) ==$/);
			if (mm)
				stage = mm[1];
		}
	}
	if (stage == '' && match(out, /Downloading|Pulling|Waiting|Extracting/))
		stage = 'pull';
	let stage_cn = {
		pull: '拉取镜像', tag: '打回滚 tag', up: '重建容器 (compose up)',
		stop: '停止旧容器', rename: '重命名留底', run: '重建容器'
	};

	let res = {
		ok: (state == 'ok' || state == 'running'),
		state: (state == 'running' || state == 'ok') ? state : 'fail',
		stage: (state == 'running') ? stage : state,
		stage_text: (state == 'running') ? (stage_cn[stage] || stage || '准备中') : '',
		role: meta.role || '',
		rollback_tag: tag,
		output: out
	};

	if (res.state == 'running') {
		res.note = '';
		return res;
	}
	if (res.state == 'ok') {
		if (uptodate)
			res.note = '镜像已是最新,未做任何改动。';
		else if (meta.role == 'compose')
			res.note = (tag != '')
				? ('compose 项目: 旧容器已被自动替换;回滚请执行: docker tag ' + tag + ' ' + meta.img + ' && ' + meta.base + ' up -d')
				: 'compose 项目: 旧容器已被自动替换。';
		else
			res.note = '旧容器已保留为 ' + meta.old_name + '(已停止);确认无误后可手动删除;回滚: docker rm -f ' + meta.name + ' && docker rename ' + meta.old_name + ' ' + meta.name;
		return res;
	}

	let why = {
		aborted: '升级已被手动中断,容器保持原状。',
		stale_fail: '升级进程意外退出(例如服务重启),请重新发起升级。',
		pull_fail: '拉取失败,容器与镜像 tag 均未改动。',
		tag_fail: '回滚 tag 创建失败,容器未改动。',
		up_fail: '拉取成功,但 compose up 失败。',
		rename_fail: '重命名留底失败,原容器已重新启动。',
		run_fail: '新容器创建失败;旧容器保留为 ' + meta.old_name + '(已停止)。'
	};
	res.note = why[state] || ('升级中断于阶段: ' + state);
	return res;
}

function update_abort(job) {
	let jd = job_dir(job);
	if (!jd)
		return { error: 'invalid job id' };
	let state = trim(read_file(jd + '/state'));
	if (state != 'running')
		return { ok: false, output: '任务已结束(' + (state || '未知') + '),无需中断。' };

	let pid = int(trim(read_file(jd + '/pid')));
	if (pid <= 0)
		return { ok: false, output: '找不到任务进程,无法中断。' };
	let alr = run('kill -0 ' + pid + ' 2>/dev/null', 5);
	if (alr.rc != 0) {
		write_file(jd + '/state', 'stale_fail\n');
		return { ok: true, output: '任务进程已自行退出。' };
	}

	// 任务用 setsid 自成进程组：整组 TERM，等 1 秒再 KILL 兜底
	run('kill -TERM -' + pid + ' 2>/dev/null; kill -TERM ' + pid + ' 2>/dev/null; ' +
	    'pkill -TERM -P ' + pid + ' 2>/dev/null; sleep 1; ' +
	    'kill -KILL -' + pid + ' 2>/dev/null; kill -KILL ' + pid + ' 2>/dev/null; ' +
	    'pkill -KILL -P ' + pid + ' 2>/dev/null', 15);
	write_file(jd + '/state', 'aborted\n');
	return { ok: true, output: '已中断升级任务 ' + job };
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

	// Which image refs are used by which containers (best-effort: exact ref / +latest / id)
	let used_by = {};
	let ps = run('docker ps -a --no-trunc --format \'{{json .}}\'', 20);
	if (ps.rc == 0) {
		let lines = split(ps.output, '\n');
		for (let i = 0; i < length(lines); i++) {
			let line = trim(lines[i]);
			if (line == '')
				continue;
			let c = json(line);
			if (!c || !c.Image)
				continue;
			let keys = [c.Image];
			let img = c.Image, last_slash = -1;
			for (let k = 0; k < length(img); k++)
				if (substr(img, k, 1) == '/')
					last_slash = k;
			if (index(substr(img, last_slash + 1), ':') < 0 && index(img, '@') < 0)
				push(keys, img + ':latest');
			for (let j = 0; j < length(keys); j++) {
				if (!used_by[keys[j]])
					used_by[keys[j]] = [];
				push(used_by[keys[j]], c.Names || '');
			}
		}
	}
	for (let i = 0; i < length(rows); i++) {
		let r = rows[i];
		let raw_hit = used_by[r.ref] || used_by[r.repository + ':' + (r.tag || 'latest')] || used_by[r.id] || used_by['sha256:' + r.id] || [];
		let seen = {};
		let names = [];
		for (let k = 0; k < length(raw_hit); k++) {
			if (!seen[raw_hit[k]]) {
				seen[raw_hit[k]] = 1;
				push(names, raw_hit[k]);
			}
		}
		r.used_by = names;
		r.in_use = length(names) > 0;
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
	let m = match(r.output, /Total reclaimed space:\s*([^\n]+)/);
	return { ok: r.rc == 0, output: r.output, reclaimed: m ? trim(m[1]) : '' };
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

function compose_yaml_from_spec(spec, name) {
	let lines = [ 'services:', '  ' + name + ':' ];
	push(lines, '    image: ' + yaml_str(spec.image));
	push(lines, '    container_name: ' + yaml_str(name));
	let restart = '' + (spec.restart || 'unless-stopped');
	if (restart != 'no')
		push(lines, '    restart: ' + restart);

	let network = trim('' + (spec.network || ''));
	let external_net = '';
	if (network == 'host' || network == 'none') {
		push(lines, '    network_mode: ' + network);
	} else if (network != '' && network != 'bridge') {
		external_net = network;
		push(lines, '    networks:');
		push(lines, '      - ' + yaml_str(network));
	}

	if (spec.privileged)
		push(lines, '    privileged: true');
	let caps = spec.cap_add;
	if (type(caps) == 'array' && length(caps)) {
		push(lines, '    cap_add:');
		for (let i = 0; i < length(caps); i++) {
			let c = trim('' + caps[i]);
			if (c != '')
				push(lines, '      - ' + yaml_str(c));
		}
	}
	if (spec.hostname && trim('' + spec.hostname) != '')
		push(lines, '    hostname: ' + yaml_str(trim('' + spec.hostname)));
	if (spec.user && trim('' + spec.user) != '')
		push(lines, '    user: ' + yaml_str(trim('' + spec.user)));
	if (spec.workdir && trim('' + spec.workdir) != '')
		push(lines, '    working_dir: ' + yaml_str(trim('' + spec.workdir)));
	if (spec.entrypoint && trim('' + spec.entrypoint) != '')
		push(lines, '    entrypoint: ' + yaml_str(trim('' + spec.entrypoint)));

	let ports = (type(spec.ports) == 'array') ? spec.ports : [];
	let pv = [];
	for (let i = 0; i < length(ports); i++) {
		let v = trim('' + ports[i]);
		if (v != '') push(pv, v);
	}
	if (length(pv)) {
		push(lines, '    ports:');
		for (let i = 0; i < length(pv); i++)
			push(lines, '      - ' + yaml_str(pv[i]));
	}

	let vols = (type(spec.volumes) == 'array') ? spec.volumes : [];
	let vv = [];
	for (let i = 0; i < length(vols); i++) {
		let v = trim('' + vols[i]);
		if (v != '') push(vv, v);
	}
	if (length(vv)) {
		push(lines, '    volumes:');
		for (let i = 0; i < length(vv); i++)
			push(lines, '      - ' + yaml_str(vv[i]));
	}

	let envs = (type(spec.env) == 'array') ? spec.env : [];
	let ev = [];
	for (let i = 0; i < length(envs); i++) {
		let v = trim('' + envs[i]);
		if (v != '') push(ev, v);
	}
	if (length(ev)) {
		push(lines, '    environment:');
		for (let i = 0; i < length(ev); i++)
			push(lines, '      - ' + yaml_str(ev[i]));
	}

	let cmd = trim('' + (spec.command || ''));
	if (cmd != '')
		push(lines, '    command: ' + yaml_str(cmd));

	if (external_net != '') {
		push(lines, 'networks:');
		push(lines, '  ' + external_net + ':');
		push(lines, '    external: true');
	}

	return joinstr(lines, '\n') + '\n';
}

function create_container(spec) {
	if (type(spec) != 'object')
		return { error: 'spec must be an object' };
	let image = trim('' + (spec.image || ''));
	if (!valid_image_ref(image))
		return { error: '非法或缺失的镜像名' };

	let name = trim('' + (spec.name || ''));
	if (name == '')
		return { error: 'compose 模式需要容器名(也用作 stack 名)' };
	if (!valid_name(name))
		return { error: '容器名不合法' };

	let restart = '' + (spec.restart || 'unless-stopped');
	let ok_policy = (restart == 'no' || restart == 'always' || restart == 'unless-stopped' || restart == 'on-failure');
	if (!ok_policy)
		return { error: '非法 restart 策略' };

	let network = trim('' + (spec.network || ''));
	if (network != '' && !valid_network_name(network))
		return { error: '非法网络名' };

	// 校验端口格式
	let ports = (type(spec.ports) == 'array') ? spec.ports : [];
	let port_re = /^([0-9.]+:)?[0-9]{1,5}(-[0-9]{1,5})?:[0-9]{1,5}(-[0-9]{1,5})?(\/(tcp|udp))?$/;
	for (let i = 0; i < length(ports); i++) {
		let v = trim('' + ports[i]);
		if (v == '') continue;
		if (!match(v, port_re))
			return { error: '端口格式不合法: ' + v };
	}
	// 校验 cap
	let caps = spec.cap_add;
	if (type(caps) == 'array')
		for (let i = 0; i < length(caps); i++) {
			let c = trim('' + caps[i]);
			if (c != '' && !match(c, /^[A-Za-z0-9_]+$/))
				return { error: '非法 cap-add: ' + c };
		}

	// 生成 compose 并写入 /etc/docker-stacks/<name>/docker-compose.yml
	let dir = '/etc/docker-stacks/' + name;
	let chk = run('if [ -e ' + shquote(dir) + ' ]; then echo exists; else echo ok; fi', 5);
	if (trim(chk.output) == 'exists')
		return { error: '目录已存在: ' + dir + ' (同名容器/stack 已存在)' };

	let yaml = compose_yaml_from_spec(spec, name);
	let mk = run('mkdir -p ' + shquote(dir), 10);
	if (mk.rc != 0)
		return { error: '无法创建目录 ' + dir + ': ' + mk.output };

	const fs = require('fs');
	let f = fs.open(dir + '/docker-compose.yml', 'w');
	if (!f)
		return { error: '无法写入 ' + dir + '/docker-compose.yml' };
	fs.write(f, yaml);
	fs.close(f);

	let r = run('docker compose -f ' + shquote(dir + '/docker-compose.yml') + ' -p ' + shquote(name) + ' up -d', 300);
	let out = '[compose 文件] ' + dir + '/docker-compose.yml\n[compose up -d]\n' + r.output;
	if (r.rc != 0)
		return { ok: false, output: out, compose_file: dir + '/docker-compose.yml' };
	return { ok: true, output: out, compose_file: dir + '/docker-compose.yml' };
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
			subnet: '',
			gateway: '',
			internal: false,
			containers_list: []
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
					for (let k = 0; k < length(cfgs); k++) {
						if (cfgs[k].Subnet && item.subnet == '')
							item.subnet = cfgs[k].Subnet;
						if (cfgs[k].Gateway && item.gateway == '')
							item.gateway = cfgs[k].Gateway;
					}
				}
				if (d.Internal)
					item.internal = true;
				if (d.Containers) {
					let n = 0;
					let cnames = [];
					for (let key in d.Containers) {
						n++;
						let cn = d.Containers[key] && d.Containers[key].Name;
						if (cn) push(cnames, cn);
					}
					item.containers = n;
					item.containers_list = cnames;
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


function image_save(ids, path) {
	if (type(ids) != 'array' || length(ids) == 0)
		return { error: '未选择镜像' };
	let refs = [];
	for (let i = 0; i < length(ids); i++) {
		let r = trim('' + ids[i]);
		if (!valid_image_ref(r) && !match(r, /^[0-9a-fA-F]{12,64}$/))
			return { error: '非法镜像: ' + r };
		push(refs, shquote(r));
	}
	path = trim('' + (path || ''));
	if (!match(path, /^\/[^
]*$/))
		return { error: '路径必须是绝对路径' };
	if (index(path, '..') >= 0)
		return { error: '路径不能包含 ..' };
	if (!match(path, /\.tar$/i))
		return { error: '文件名需以 .tar 结尾' };
	// 目标目录必须已存在且可写(不自动创建)
	let last_slash = -1;
	for (let i = 0; i < length(path); i++)
		if (substr(path, i, 1) == '/') last_slash = i;
	let dir = substr(path, 0, last_slash) || '/';
	let dchk = run('test -d ' + shquote(dir) + ' && test -w ' + shquote(dir) + ' && echo ok', 5);
	if (trim(dchk.output) != 'ok')
		return { error: '目录不存在或不可写: ' + dir };
	let r = run('docker save -o ' + shquote(path) + ' ' + joinstr(refs, ' '), 1800);
	if (r.rc != 0)
		return { ok: false, output: r.output };
	let sz = run('wc -c < ' + shquote(path), 10);
	return { ok: true, path: path, size: int(trim(sz.output)) || 0 };
}

function image_load(path) {
	path = trim('' + (path || ''));
	if (index(path, '..') >= 0)
		return { error: '路径不能包含 ..' };
	if (!match(path, /^\/[^
]*\.(tar|tar\.gz|tgz)$/i))
		return { error: '只支持以 .tar / .tar.gz / .tgz 结尾的绝对路径' };
	let chk = run('test -f ' + shquote(path) + ' && echo ok', 5);
	if (trim(chk.output) != 'ok')
		return { error: '文件不存在: ' + path };
	let r = run('docker load -i ' + shquote(path), 1800);
	return { ok: r.rc == 0, output: r.output };
}

function list_tar_files(dir) {
	let d = trim('' + (dir || '')) || '/opt/docker/images';
	if (!match(d, /^\/[^
]*$/))
		return { error: '路径必须是绝对路径' };
	if (index(d, '..') >= 0)
		return { error: '路径不能包含 ..' };
	let chk = run('test -d ' + shquote(d) + ' && echo ok', 5);
	if (trim(chk.output) != 'ok')
		return { dir: d, files: [], missing: true };
	// 列出目录内直接的 .tar/.tar.gz/.tgz 文件
	let cmd = 'for f in ' + shquote(d) + '/*.tar ' + shquote(d) + '/*.tar.gz ' + shquote(d) + '/*.tgz; do [ -f "$f" ] || continue; printf "%s|" "$f"; wc -c < "$f" | tr -d "\n"; printf "|"; date -r "$f" +%s; done';
	let r = run(cmd, 15);
	let files = [];
	let base = length(d) - (substr(d, length(d) - 1, 1) == '/' ? 1 : 0); // 去尾斜杠算前缀长度
	let prefix = substr(d, 0, base) + '/';
	let lines = split(r.output, '\n');
	for (let i = 0; i < length(lines); i++) {
		let line = trim(lines[i]);
		if (line == '') continue;
		let p1 = index(line, '|');
		if (p1 < 0) continue;
		let p2 = index(substr(line, p1 + 1), '|');
		if (p2 < 0) continue;
		p2 += p1 + 1;
		let full = substr(line, 0, p1);
		let size = int(substr(line, p1 + 1, p2 - p1 - 1)) || 0;
		let mtime = int(trim(substr(line, p2 + 1))) || 0;
		let name = index(full, prefix) == 0 ? substr(full, length(prefix)) : full;
		push(files, { name: name, path: full, size: size, mtime: mtime });
	}
	// 新的在前
	for (let i = 0; i < length(files); i++)
		for (let j = i + 1; j < length(files); j++)
			if (files[j].mtime > files[i].mtime) {
				let tmp = files[i]; files[i] = files[j]; files[j] = tmp;
			}
	return { dir: d, files: files };
}

function remove_tar_file(path, dir) {
	path = trim('' + (path || ''));
	dir = trim('' + (dir || '')) || '/opt/docker/images';
	if (!match(path, /^\/[^
]*\.(tar|tar\.gz|tgz)$/i))
		return { error: '仅允许删除 .tar/.tgz 文件' };
	if (index(path, '..') >= 0)
		return { error: '非法路径' };
	if (index(path, dir + '/') != 0)
		return { error: '文件不在镜像目录内' };
	let r = run('rm -f ' + shquote(path), 10);
	return { ok: r.rc == 0, output: r.output };
}

function image_tag(id, tag) {
	id = trim('' + (id || ''));
	tag = trim('' + (tag || ''));
	if (!valid_image_ref(id) && !match(id, /^[0-9a-fA-F]{12,64}$/))
		return { error: '非法镜像标识' };
	if (!valid_image_ref(tag) || index(tag, ':') < 0 && index(tag, '/') < 0) {
		// 允许不带斜杠的裸仓库名(如 jellyfin:new)
	}
	if (!match(tag, /^[A-Za-z0-9][A-Za-z0-9._\/:@-]{0,255}$/))
		return { error: '非法 tag' };
	let r = run('docker tag ' + shquote(id) + ' ' + shquote(tag), 30);
	return { ok: r.rc == 0, output: r.output };
}

function image_untag(ref) {
	ref = trim('' + (ref || ''));
	if (!match(ref, /^[A-Za-z0-9][A-Za-z0-9._\/:@-]{0,255}$/))
		return { error: '非法镜像引用' };
	let r = run('docker rmi ' + shquote(ref), 60);
	return { ok: r.rc == 0, output: r.output };
}

function collect_nets() {
	let out = [];
	let ls = run('docker network ls -q', 15);
	let ids = split(trim(ls.output), '\n');
	let args = [];
	for (let i = 0; i < length(ids); i++) {
		let id = trim(ids[i]);
		if (id != '') push(args, shquote(id));
	}
	if (length(args) == 0)
		return out;
	let ins = run('docker network inspect ' + joinstr(args, ' '), 30);
	try {
		let arr = json(ins.output);
		if (arr)
			for (let i = 0; i < length(arr); i++) {
				let d = arr[i];
				if (d.IPAM && d.IPAM.Config)
					for (let j = 0; j < length(d.IPAM.Config); j++) {
						let cfg = d.IPAM.Config[j];
						if (cfg && cfg.Subnet)
							push(out, { name: d.Name || '', subnet: cfg.Subnet, gateway: cfg.Gateway || '' });
					}
			}
	} catch (e) {}
	return out;
}

function network_create(name, driver, subnet, gateway, internal, parent) {
	name = trim('' + (name || ''));
	if (!match(name, /^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/))
		return { error: '网络名不合法(字母开头,字母/数字/_-., 最长 63)' };
	driver = trim('' + (driver || 'bridge'));
	if (driver != 'bridge' && driver != 'macvlan')
		return { error: '仅支持 bridge / macvlan' };
	subnet = trim('' + (subnet || ''));
	gateway = trim('' + (gateway || ''));
	parent = trim('' + (parent || ''));
	internal = !!internal;

	let existing = collect_nets();
	if (subnet != '') {
		let r = cidr_range(subnet);
		if (!r)
			return { error: '子网格式不对(示例: 172.30.0.0/16)' };
		for (let i = 0; i < length(existing); i++) {
			let er = cidr_range(existing[i].subnet);
			if (er && ranges_overlap(r, er))
				return { error: '与已有网络 ' + existing[i].name + '(' + existing[i].subnet + ') 重叠' };
		}
		if (gateway != '') {
			let gv = ipv4_to_int(gateway);
			if (gv < 0)
				return { error: '网关 IP 不合法' };
			if (gv < r[0] || gv > r[1])
				return { error: '网关不在子网内' };
		}
	} else {
		let picked = '';
		for (let n = 16; n <= 31 && picked == ''; n++) {
			let cand = '172.' + n + '.0.0/16';
			let cr = cidr_range(cand);
			let busy = false;
			for (let j = 0; j < length(existing); j++) {
				let er = cidr_range(existing[j].subnet);
				if (er && ranges_overlap(cr, er)) { busy = true; break; }
			}
			if (!busy) picked = cand;
		}
		if (picked == '')
			return { error: '172.16/12 内没有可用的 /16,请手动指定子网' };
		subnet = picked;
	}

	let cmd = 'docker network create --driver ' + shquote(driver);
	cmd += ' --subnet ' + shquote(subnet);
	if (gateway != '')
		cmd += ' --gateway ' + shquote(gateway);
	if (internal)
		cmd += ' --internal';
	if (driver == 'macvlan') {
		if (!match(parent, /^[A-Za-z0-9_.-]{1,32}$/))
			return { error: 'macvlan 需要合法的父接口名(如 br-lan)' };
		cmd += ' -o parent=' + shquote(parent);
	}
	cmd += ' ' + shquote(name);
	let r = run(cmd, 30);
	if (r.rc != 0)
		return { ok: false, output: trim(r.output) };
	return { ok: true, name: name, subnet: subnet, output: trim(r.output) };
}

function network_remove(name) {
	name = trim('' + (name || ''));
	if (!match(name, /^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/))
		return { error: '网络名不合法' };
	if (name == 'bridge' || name == 'host' || name == 'none')
		return { error: '系统网络(bridge/host/none)不可删除' };
	let ins = run('docker network inspect ' + shquote(name), 10);
	if (ins.rc != 0)
		return { error: '网络不存在或不可见: ' + trim(ins.output) };
	try {
		let arr = json(ins.output);
		let d = arr && arr[0];
		let n = 0;
		if (d && d.Containers)
			for (let k in d.Containers) n++;
		if (n > 0)
			return { error: '网络仍被 ' + n + ' 个容器使用,无法删除' };
	} catch (e) {
		return { error: '无法解析网络信息' };
	}
	let r = run('docker network rm ' + shquote(name), 15);
	return { ok: r.rc == 0, output: r.output, rc: r.rc };
}

function volumes_in_use() {
	// volume name -> [container names]
	let map = {};
	let ps = run("docker ps -a --format '{{json .}}'", 20);
	if (ps.rc != 0)
		return map;
	let names = [];
	let lines = split(trim(ps.output), '\n');
	for (let i = 0; i < length(lines); i++) {
		let line = trim(lines[i]);
		if (line == '') continue;
		try {
			let c = json(line);
			if (c && c.Names)
				push(names, shquote(c.Names));
		} catch (e) {}
	}
	if (length(names) == 0)
		return map;
	let ins = run('docker inspect ' + joinstr(names, ' '), 60);
	try {
		let arr = json(ins.output);
		if (arr) {
			for (let i = 0; i < length(arr); i++) {
				let arrc = arr[i];
				let cname = replace(arrc.Name || '', /^\//, '');
				let mounts = arrc.Mounts || [];
				for (let j = 0; j < length(mounts); j++) {
					let m = mounts[j];
					if (m.Type == 'volume' && m.Name) {
						if (!map[m.Name]) map[m.Name] = [];
						push(map[m.Name], cname);
					}
				}
			}
		}
	} catch (e) {}
	return map;
}

function container_bind_mounts() {
	// [{container, type, source, destination, rw}] - 所有容器的挂载（含 bind）
	let out = [];
	let ps = run("docker ps -a --format '{{.Names}}'", 20);
	if (ps.rc != 0)
		return out;
	let names = [];
	let lines = split(trim(ps.output), '\n');
	for (let i = 0; i < length(lines); i++) {
		let n = trim(lines[i]);
		if (n != '') push(names, shquote(n));
	}
	if (length(names) == 0)
		return out;
	let ins = run('docker inspect ' + joinstr(names, ' '), 60);
	try {
		let arr = json(ins.output);
		if (arr) {
			for (let i = 0; i < length(arr); i++) {
				let cname = replace(arr[i].Name || '', /^\//, '');
				let mounts = arr[i].Mounts || [];
				for (let j = 0; j < length(mounts); j++) {
					let m = mounts[j];
					if (m.Type == 'bind' || m.Type == 'volume') {
						push(out, {
							container: cname,
							type: m.Type,
							source: m.Source || '',
							destination: m.Destination || '',
							rw: m.RW !== false
						});
					}
				}
			}
		}
	} catch (e) {}
	return out;
}

function volume_sizes() {
	// name -> size string, 解析 `docker system df -v` 的 Local Volumes 段
	let map = {};
	let r = run('docker system df -v', 30);
	if (r.rc != 0)
		return map;
	let in_vol = false;
	let seen_header = false;
	let lines = split(r.output, '\n');
	for (let i = 0; i < length(lines); i++) {
		let line = lines[i];
		if (index(line, 'Local Volumes') >= 0) { in_vol = true; continue; }
		if (in_vol) {
			if (trim(line) == '') { if (seen_header) break; continue; }
			if (index(line, 'VOLUME NAME') >= 0) { seen_header = true; continue; }
			let m = match(line, /^([0-9a-f]{6,64})[ 	]+[0-9]+[ 	]+([0-9.]+[ 	]*[kMGTPEBi]+B?)/);
			if (m) map[m[1]] = trim(m[2]);
		}
	}
	return map;
}

function list_volumes() {
	let r = run('docker volume ls --format \'{{json .}}\'', 20);
	if (r.rc != 0)
		return { error: r.output };
	let used = volumes_in_use();
	let sizes = volume_sizes();
	let rows = [];
	let raw = split(r.output, '\n');
	for (let i = 0; i < length(raw); i++) {
		let line = trim(raw[i]);
		if (line == '')
			continue;
		let c = json(line);
		if (!c)
			continue;
		let nm = c.Name || '';
		let used_by = used[nm] || [];
		push(rows, {
			name: nm,
			driver: c.Driver || '',
			scope: c.Scope || '',
			mountpoint: c.Mountpoint || '',
			created: c.CreatedAt || '',
			size: sizes[nm] || '',
			in_use: length(used_by) > 0,
			used_by: used_by
		});
	}
	return { volumes: rows, bind_mounts: container_bind_mounts() };
}

function volume_prune() {
	let r = run('docker volume prune -f', 60);
	let m = match(r.output, /Total reclaimed space:\s*([^\n]+)/);
	return { ok: r.rc == 0, output: r.output, reclaimed: m ? trim(m[1]) : '' };
}

function remove_volume(name, force) {
	if (!valid_name(name))
		return { error: '非法 volume 名' };
	let r = run('docker volume rm ' + (force ? '-f ' : '') + shquote(name), 30);
	r.ok = (r.rc == 0);
	return r;
}

function events(include_exec) {
	// 回看最近 24h 的 docker 事件(JSON Lines,截取末尾 200 条)
	let grep_part = include_exec ? '' : ' | grep -v exec_';
	let r = run("T=$(date +%s); SINCE=$((T - 86400)); docker events --since $SINCE --until $T --filter type=container --filter type=image --filter type=network --filter type=volume --format '{{json .}}'" + grep_part + " | tail -n 100", 30);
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
			if (!include_exec && index(action, 'exec_') == 0)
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

// ---- 内核页：系统信息 + LuCI 应用在线升级 ------------------------------
// 与 luci-app-caddy 一致：升级包从本仓库的滚动 Release 拉取，
// VERSION / SHA256SUMS / <pkg>-latest.apk 由 CI 随包发布。

const REL_BASE = 'https://github.com/urbanescavenger/MortOP/releases/download/dockermort-latest';
const UPGRADE_DIR = '/tmp/dockermort-upgrade';
const RELEASE_MARK = '/etc/luci-app-dockermort.release';

function sys_info() {
	let k = run('uname -r', 5);
	let a = run('uname -m', 5);
	let d = run('cat /etc/openwrt_release 2>/dev/null', 5);
	let desc = '';
	let m = match(d.output || '', /DISTRIB_DESCRIPTION='([^']*)'/);
	if (m) desc = m[1];
	let dv = run("docker version --format '{{.Server.Version}}' 2>/dev/null", 15);
	return {
		kernel: trim(k.output),
		arch: trim(a.output),
		dist: desc,
		docker: trim(dv.output)
	};
}

function dockermort_apk_version() {
	let r = run('apk list -I luci-app-dockermort 2>/dev/null', 10);
	let m = match(r.output || '', /luci-app-dockermort-([0-9][A-Za-z0-9.\-]*)/);
	return m ? m[1] : '';
}

// 上次成功升级时记下的 Release 版本(含 +sha 后缀)，比 apk 版本更能反映是否最新
function installed_release() {
	let f = fs.open(RELEASE_MARK, 'r');
	if (!f) return '';
	let s = f.read('all') || '';
	f.close();
	return trim(s);
}

function luci_check() {
	let apk_v = dockermort_apk_version();
	let cur = installed_release() || apk_v;
	let latest = '';
	let r = run('curl -fsSL -m 12 ' + shquote(REL_BASE + '/VERSION'), 17);
	if (r.rc == 0) latest = trim(r.output);
	if (latest == '') {
		// fallback: 分支 Makefile 里的版本号
		let m2 = run('curl -fsSL -m 12 ' + shquote('https://raw.githubusercontent.com/urbanescavenger/MortOP/openwrt-official/luci-app-dockermort/Makefile'), 17);
		let mm = match(m2.output || '', /PKG_VERSION:=([0-9][0-9A-Za-z.\-]*)/);
		if (mm) latest = mm[1];
	}
	return {
		current: cur,
		apk_version: apk_v,
		latest: latest,
		update_available: (latest != '' && cur != latest),
		url: REL_BASE + '/luci-app-dockermort-latest.apk',
		sums_url: REL_BASE + '/SHA256SUMS'
	};
}

function upgrade_paths() {
	let dir = UPGRADE_DIR;
	return { dir: dir, state: dir + '/state', stage: dir + '/stage', log: dir + '/log',
	         pid: dir + '/pid', run: dir + '/run.sh' };
}

function upgrade_status() {
	let p = upgrade_paths();
	let state = trim(read_file(p.state));
	if (state == '')
		return { state: 'idle', running: false, stage: '', log: '' };
	let pid = int(trim(read_file(p.pid)));
	if (state == 'running') {
		if (pid > 0) {
			if (run('kill -0 ' + pid + ' 2>/dev/null', 5).rc != 0)
				state = 'fail:stale';
		} else {
			let mt = 0;
			try { mt = fs.stat(p.state).mtime; } catch (e) { mt = 0; }
			if (mt > 0 && time() - mt > 120)
				state = 'fail:stale';
		}
	}
	let lr = run('tail -c 8000 ' + shquote(p.log) + ' 2>/dev/null', 10);
	return { state: state, running: (state == 'running'), stage: trim(read_file(p.stage)), log: lr.output || '' };
}

function upgrade_start(url) {
	let p = upgrade_paths();
	let st = upgrade_status();
	if (st.running)
		return { ok: true, reused: true, state: 'running' };

	url = trim('' + (url || ''));
	if (!match(url, /^https?:\/\/[!-~]+$/))
		return { error: '下载地址必须是 http(s) URL' };

	run('rm -rf ' + shquote(p.dir) + ' && mkdir -p ' + shquote(p.dir), 10);
	// 先写 running，避免 job_start 返回与脚本写 pid 之间 UI 看到 idle
	write_file(p.state, 'running\n');
	write_file(p.stage, 'start\n');

	let s = '#!/bin/sh\n';
	s += 'J=' + shquote(p.dir) + '\n';
	s += 'echo $$ > "$J/pid"\n';
	s += 'say() { echo "== $* ==" >> "$J/log"; printf "%s\\n" "$1" > "$J/stage"; }\n';
	s += 'fail() { printf "fail:%s\\n" "$1" > "$J/state"; exit 1; }\n';
	s += 'say download\n';
	s += 'curl -fsSL --connect-timeout 15 --max-time 300 -o /tmp/luci-app-dockermort-latest.apk ' + shquote(url) + ' >> "$J/log" 2>&1 || fail download\n';
	s += '[ -s /tmp/luci-app-dockermort-latest.apk ] || fail download\n';
	s += 'curl -fsSL --connect-timeout 15 --max-time 60 -o /tmp/dockermort-version ' + shquote(REL_BASE + '/VERSION') + ' >> "$J/log" 2>&1 || true\n';
	s += 'say verify\n';
	s += 'if curl -fsSL -m 20 -o /tmp/dockermort-sums ' + shquote(REL_BASE + '/SHA256SUMS') + ' >> "$J/log" 2>&1; then\n';
	s += '  ( cd /tmp && sha256sum -c /tmp/dockermort-sums >> "$J/log" 2>&1 ) || fail sha256\n';
	s += 'else\n';
	s += '  echo "SHA256SUMS unavailable, skip verify" >> "$J/log"\n';
	s += 'fi\n';
	s += 'say install\n';
	s += 'apk add --allow-untrusted --force-reinstall /tmp/luci-app-dockermort-latest.apk >> "$J/log" 2>&1 || fail install\n';
	s += 'if [ -s /tmp/dockermort-version ]; then cp -f /tmp/dockermort-version ' + shquote(RELEASE_MARK) + '; fi\n';
	s += 'rm -f /tmp/luci-app-dockermort-latest.apk /tmp/dockermort-sums /tmp/dockermort-version\n';
	s += 'say rpcd\n';
	s += 'printf "ok\\n" > "$J/state"\n';
	s += '/etc/init.d/rpcd reload >> "$J/log" 2>&1\n';

	if (!write_file(p.run, s))
		return { error: '无法写入升级脚本' };
	run('chmod 755 ' + shquote(p.run), 5);

	let launch = '(if command -v setsid >/dev/null 2>&1; then setsid /bin/sh ' + shquote(p.run)
		+ ' </dev/null >/dev/null 2>&1 & else nohup /bin/sh ' + shquote(p.run)
		+ ' </dev/null >/dev/null 2>&1 & fi)';
	let lr = run(launch, 10);
	if (lr.rc != 0) {
		write_file(p.state, 'fail:launch\n');
		return { ok: false, error: '无法启动升级任务: ' + lr.output };
	}
	return { ok: true, state: 'running' };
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
		           call: function(req) { return update_start(req.args.name); } },
		update_status: { args: { job: '' },
		           call: function(req) { return update_status(req.args.job); } },
		update_abort: { args: { job: '' },
		           call: function(req) { return update_abort(req.args.job); } },
		export:  { args: { name: '' },
		           call: function(req) { return export_container(req.args.name); } },
		images:  { call: function() { return list_images(); } },
		image_pull: { args: { ref: '' },
		           call: function(req) { return image_pull(req.args.ref); } },
		image_remove: { args: { id: '', force: false },
		           call: function(req) { return image_remove(req.args.id, req.args.force); } },
		image_prune: { call: function() { return image_prune(); } },
		image_save: { args: { ids: [], path: '' },
		           call: function(req) { return image_save(req.args.ids, req.args.path); } },
		image_load: { args: { path: '' },
		           call: function(req) { return image_load(req.args.path); } },
		image_tars: { args: { dir: '' },
		           call: function(req) { return list_tar_files(req.args.dir); } },
		image_tar_rm: { args: { path: '', dir: '' },
		           call: function(req) { return remove_tar_file(req.args.path, req.args.dir); } },
		image_tag: { args: { id: '', tag: '' },
		           call: function(req) { return image_tag(req.args.id, req.args.tag); } },
		image_untag: { args: { ref: '' },
		           call: function(req) { return image_untag(req.args.ref); } },
		network_create: { args: { name: '', driver: 'bridge', subnet: '', gateway: '', internal: false, parent: '' },
		           call: function(req) { return network_create(req.args.name, req.args.driver, req.args.subnet, req.args.gateway, req.args.internal, req.args.parent); } },
		network_remove: { args: { name: '' },
		           call: function(req) { return network_remove(req.args.name); } },
		networks: { call: function() { return list_networks(); } },
		create:  { args: { spec: {} },
		           call: function(req) { return create_container(req.args.spec); } },
		status:  { call: function() { return dockerd_status(); } },
		networks_health: { call: function() { return networks_health(); } },
		volumes: { call: function() { return list_volumes(); } },
		volume_remove: { args: { name: '', force: false },
		           call: function(req) { return remove_volume(req.args.name, req.args.force); } },
		volume_prune: { call: function() { return volume_prune(); } },
		events:  { args: { all: false },
		           call: function(req) { return events(req.args.all); } },
		docker0_fix: { call: function() { return docker0_fix(); } },
		set_auto_start: { args: { enabled: false },
		           call: function(req) { return set_auto_start(req.args.enabled); } },
		dockerd_action: { args: { action: '' },
		           call: function(req) { return dockerd_action(req.args.action); } },
		config_get: { call: function() { return dockerd_config_get(); } },
		config_set: { args: { cfg: {} },
		           call: function(req) { return dockerd_config_set(req.args.cfg); } },
		console_start: { args: { name: '', cmd: '', port: 0, uid: '', tls: false },
		           call: function(req) { return console_start(req.args.name, req.args.cmd, req.args.port, req.args.uid, req.args.tls); } },
		sys_info: { call: function() { return sys_info(); } },
		luci_check: { call: function() { return luci_check(); } },
		upgrade_status: { call: function() { return upgrade_status(); } },
		upgrade_start: { args: { url: '' },
		           call: function(req) { return upgrade_start(req.args.url); } }
	}
};
