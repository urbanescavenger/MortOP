'use strict';

// rpcd backend for luci-app-caddy (minimal).
// Manages the hand-written /etc/caddy/Caddyfile used by the MortOP firmware:
// read -> validate (staged copy) -> backup -> write -> reload/restart.
//
// `caddy reload` needs the admin endpoint; the default Caddyfile sets
// `admin off`, so a failed reload falls back to `/etc/init.d/caddy restart`.
// If the restarted service is not alive, save_config() restores the previous
// file and restarts again.

const fs = require('fs');

const PROG     = '/usr/bin/caddy';
const INIT     = '/etc/init.d/caddy';
const CONF     = '/etc/caddy/Caddyfile';
const CONF_DIR = '/etc/caddy';
const STAGE    = '/tmp/caddy-staged.Caddyfile';
const BAK      = CONF + '.bak.';
const MAX_CONF = 1048576;   // 1 MiB
const MAX_OUT  = 65536;
const JOBS     = '/tmp/caddy-jobs';
const REL_BASE = 'https://github.com/urbanescavenger/MortOP/releases/download/caddy-latest';

function shquote(s) {
	return "'" + replace('' + s, "'", "'\\''") + "'";
}

function run(cmdline, timeout, maxout) {
	timeout = timeout || 30;
	let argv = 'timeout -s KILL ' + int(timeout) + ' /bin/sh -c ' + shquote(cmdline + ' 2>&1');
	let p = null;
	try { p = fs.popen(argv, 'r'); } catch (e) { p = null; }
	if (!p)
		return { rc: -1, output: 'failed to spawn shell' };
	let out = p.read('all') || '';
	let rc = p.close();
	let cap = int(maxout) || MAX_OUT;
	if (length(out) > cap)
		out = substr(out, 0, cap) + '\n...[truncated]';
	return { rc: rc, output: out };
}

function read_file(p) {
	let f = null;
	try { f = fs.open(p, 'r'); } catch (e) { return ''; }
	if (!f)
		return '';
	let s = '';
	try { s = f.read('all') || ''; } catch (e) { s = ''; }
	f.close();
	return s;
}

function write_file(p, s) {
	let f = null;
	try { f = fs.open(p, 'w'); } catch (e) { return false; }
	if (!f)
		return false;
	f.write(s);
	f.close();
	return true;
}

function stat_conf() {
	try { return fs.stat(CONF); } catch (e) { return null; }
}

function stamp() {
	let r = run('date +%Y%m%d-%H%M%S', 5);
	return trim(r.output) || 'now';
}

function is_running() {
	return run('pidof caddy >/dev/null 2>&1', 5).rc == 0;
}

function logs(tail) {
	let n = int(tail) || 200;
	if (n < 20) n = 20;
	if (n > 2000) n = 2000;
	let r = run('logread -e caddy 2>/dev/null | tail -n ' + n, 15);
	return r.output || '';
}

function module_list() {
	// Only the top-level modules matter here; `layer4.*` submodules would
	// otherwise flood the status page.
	let r = run(PROG + ' list-modules 2>/dev/null | grep -x -e layer4 -e http.handlers.webdav | tr "\\n" " "', 15);
	let out = [];
	let parts = split(trim(r.output), ' ');
	for (let i = 0; i < length(parts); i++) {
		let m = parts[i];
		if (m == 'http.handlers.webdav')
			m = 'webdav';
		if (m != '')
			push(out, m);
	}
	return out;
}

function status() {
	let s = stat_conf();
	let ver = '';
	let v = run(PROG + ' version', 10);
	if (v.rc == 0) {
		let f = split(trim(v.output), ' ');
		if (length(f) > 0)
			ver = f[0];
	}
	let pid = trim(run('pidof caddy 2>/dev/null', 5).output);
	let bcount = int(trim(run('ls -1 ' + shquote(CONF) + '.bak.* 2>/dev/null | wc -l', 5).output)) || 0;
	return {
		running: is_running(),
		pid: int(pid) || 0,
		version: ver,
		modules: module_list(),
		enabled: run(INIT + ' enabled', 5).rc == 0,
		binary: PROG,
		config: CONF,
		exists: !!s,
		size: s ? s.size : 0,
		mtime: s ? s.mtime : 0,
		backups: bcount
	};
}

function get_config() {
	let s = stat_conf();
	return {
		path: CONF,
		content: read_file(CONF),
		exists: !!s,
		size: s ? s.size : 0,
		mtime: s ? s.mtime : 0
	};
}

function validate_text(text) {
	run('mkdir -p /tmp', 5);
	if (!write_file(STAGE, text))
		return { ok: false, rc: -1, output: '无法写入暂存文件 ' + STAGE };
	let r = run(PROG + ' validate --config ' + shquote(STAGE) + ' --adapter caddyfile', 25);
	return { ok: r.rc == 0, rc: r.rc, output: r.output };
}

function prune_backups() {
	run('for f in $(ls -1t ' + shquote(CONF) + '.bak.* 2>/dev/null | tail -n +6); do rm -f "$f"; done', 10);
}

function apply_config() {
	if (!is_running()) {
		let r = run(INIT + ' start', 30);
		return { ok: r.rc == 0 && is_running(), method: 'start', output: r.output };
	}

	let r = run(PROG + ' reload --config ' + shquote(CONF) + ' --adapter caddyfile', 20);
	if (r.rc == 0)
		return { ok: true, method: 'reload', output: r.output };

	// Reload failed. Two cases:
	//   1) admin endpoint unreachable (Caddyfile has `admin off`, or the
	//      instance died): the only way to apply is a restart.
	//   2) admin reachable but the new config was rejected while loading:
	//      the old config is still serving, so restarting would only create
	//      downtime. Tell the caller to roll back the file and leave it be.
	let out = r.output || '';
	if (match(out, /caddy responded with error|HTTP [45][0-9][0-9]|loading new config/)) {
		return {
			ok: false,
			method: 'reload',
			admin_reachable: true,
			output: 'reload 被 Caddy 拒绝，旧配置仍在运行（未重启）:\n' + out
		};
	}

	let s = run(INIT + ' restart', 30);
	run('sleep 3', 6);
	let up = is_running();
	let res = {
		ok: up,
		method: 'restart',
		output: 'reload 失败(Caddyfile 里 admin off 时属正常):\n' + r.output + '\nrestart 输出:\n' + s.output
	};
	if (up)
		res.note = 'admin 接口不可用，已用 restart 应用新配置';
	else
		res.logs = logs(60);
	return res;
}

function save_config(text) {
	if (type(text) != 'string')
		return { error: '缺少配置内容' };
	if (length(text) > MAX_CONF)
		return { error: '配置过大 (上限 1 MiB)' };

	let old = read_file(CONF);
	let was_running = is_running();

	let v = validate_text(text);
	if (!v.ok)
		return { ok: false, stage: 'validate', error: '校验未通过，现有配置未改动', output: v.output };

	run('mkdir -p ' + shquote(CONF_DIR), 5);
	let bak = '';
	if (old != '') {
		bak = BAK + stamp();
		if (!write_file(bak, old))
			return { error: '无法写入备份 ' + bak };
		run('chmod 600 ' + shquote(bak), 5);
		prune_backups();
	}

	if (!write_file(CONF, text))
		return { error: '无法写入 ' + CONF };
	run('chmod 644 ' + shquote(CONF), 5);

	if (!was_running)
		return { ok: true, method: 'none', note: '服务当前未运行，配置已保存但未启动', backup: bak };

	let a = apply_config();
	if (!a.ok) {
		if (old != '')
			write_file(CONF, old);
		else
			run('rm -f ' + shquote(CONF), 5);

		// Admin reachable -> old config never stopped serving; file rollback
		// is enough, restarting would just add downtime.
		if (a.admin_reachable) {
			run('sleep 1', 3);
			return {
				ok: false,
				stage: 'apply',
				error: '新配置未被 Caddy 接受，已回滚到上一版；旧配置仍在运行，未重启',
				output: a.output,
				logs: logs(40)
			};
		}

		let rr = run(INIT + ' restart', 30);
		run('sleep 3', 6);
		return {
			ok: false,
			stage: 'apply',
			error: '新配置应用失败，已回滚到上一版' + (old != '' ? '' : '(原文件不存在，已删除)'),
			output: a.output + '\n回滚后 restart:\n' + rr.output,
			logs: logs(80)
		};
	}

	return { ok: true, method: a.method, note: a.note || '', backup: bak, output: a.output };
}

function action(act) {
	if (act != 'start' && act != 'stop' && act != 'restart' && act != 'reload')
		return { error: 'invalid action' };
	if (act == 'reload')
		return apply_config();
	let r = run(INIT + ' ' + act, 30);
	run('sleep 1', 3);
	return { ok: r.rc == 0, output: r.output, running: is_running() };
}

function set_autostart(enabled) {
	let want = !!enabled;
	let cur = run(INIT + ' enabled', 5).rc == 0;
	if (cur == want)
		return { ok: true, changed: false, enabled: cur };
	let r = run(INIT + ' ' + (want ? 'enable' : 'disable'), 15);
	let now = run(INIT + ' enabled', 5).rc == 0;
	return { ok: r.rc == 0 && now == want, changed: now != cur, enabled: now, output: r.output };
}

// ---- 升级：检查 --------------------------------------------------------

function arch_name() {
	let a = trim(run('uname -m', 5).output);
	if (a == 'x86_64') return 'amd64';
	if (a == 'aarch64') return 'arm64';
	if (match(a, /^armv7/)) return 'armv7';
	if (match(a, /^armv6/)) return 'armv6';
	if (a == 'i686' || a == 'i386') return '386';
	if (a == 'riscv64') return 'riscv64';
	return a || 'amd64';
}

function caddy_version() {
	let r = run(PROG + ' version', 10);
	if (r.rc != 0) return '';
	let f = split(trim(r.output), ' ');
	return (length(f) > 0) ? f[0] : '';
}

// Same portal + module pins as diy-part2.sh. Editable from the UI.
function caddy_default_url() {
	return 'https://caddyserver.com/api/download?os=linux&arch=' + arch_name()
		+ '&p=github.com/mholt/caddy-l4@v0.1.2&p=github.com/mholt/caddy-webdav';
}

function curl_json(url, timeout) {
	let t = int(timeout) || 12;
	let r = run('curl -fsSL -m ' + t + ' ' + shquote(url), t + 5, 1048576);
	if (r.rc != 0) return null;
	try { return json(trim(r.output)); } catch (e) { return null; }
}

function caddy_check() {
	let cur = caddy_version();
	let latest = '';

	// github.com/.../releases/latest 302-redirects to .../tag/vX.Y.Z.
	// The JSON API payload is ~260 KB and would be truncated by run().
	let r = run('curl -s -m 12 -o /dev/null -w "%{redirect_url}" https://github.com/caddyserver/caddy/releases/latest', 17);
	let m = match(trim(r.output || ''), /\/releases\/tag\/(v[^\/\s]+)$/);
	if (m) latest = m[1];

	if (latest == '') {
		let j = curl_json('https://api.github.com/repos/caddyserver/caddy/releases/latest', 12);
		if (j && j.tag_name) latest = '' + j.tag_name;
	}

	return {
		current: cur,
		latest: latest,
		arch: arch_name(),
		url: caddy_default_url(),
		update_available: (cur != '' && latest != '' && cur != latest)
	};
}

function apk_version() {
	let r = run('apk list -I luci-app-caddy 2>/dev/null', 10);
	let m = match(r.output || '', /luci-app-caddy-([0-9][A-Za-z0-9.\-]*)/);
	return m ? m[1] : '';
}

function luci_check() {
	let cur = apk_version();
	let latest = '';
	let r = run('curl -fsSL -m 12 ' + shquote(REL_BASE + '/VERSION'), 17);
	if (r.rc == 0) latest = trim(r.output);
	if (latest == '') {
		// fallback: version recorded in the branch's Makefile
		let m2 = run('curl -fsSL -m 12 ' + shquote('https://raw.githubusercontent.com/urbanescavenger/MortOP/openwrt-official/luci-app-caddy/Makefile'), 17);
		let mm = match(m2.output || '', /PKG_VERSION:=([0-9][0-9A-Za-z.\-]*)/);
		if (mm) latest = mm[1];
	}
	let avail = (cur != '' && latest != '' && index(cur, latest) != 0);
	return {
		current: cur,
		latest: latest,
		update_available: avail,
		url: REL_BASE + '/luci-app-caddy-latest.apk',
		sums_url: REL_BASE + '/SHA256SUMS'
	};
}

// ---- 升级：后台任务 ----------------------------------------------------

function job_paths(kind) {
	if (kind != 'caddy' && kind != 'luci') return null;
	let dir = JOBS + '/' + kind;
	return { dir: dir, state: dir + '/state', stage: dir + '/stage', log: dir + '/log', pid: dir + '/pid', run: dir + '/run.sh' };
}

function job_status(kind) {
	let p = job_paths(kind);
	if (!p) return { error: 'invalid job kind' };
	let state = trim(read_file(p.state));
	if (state == '') return { state: 'idle', running: false, stage: '', log: '' };
	let pid = int(trim(read_file(p.pid)));
	if (state == 'running') {
		if (pid > 0) {
			if (run('kill -0 ' + pid + ' 2>/dev/null', 5).rc != 0)
				state = 'fail:stale';
		} else {
			// Script has not written its pid yet; only treat it as stale
			// if the state file is old (the launch itself failed).
			let mt = 0;
			try { mt = fs.stat(p.state).mtime; } catch (e) { mt = 0; }
			if (mt > 0 && time() - mt > 120)
				state = 'fail:stale';
		}
	}
	let logr = run('tail -c 8000 ' + shquote(p.log) + ' 2>/dev/null', 10);
	return {
		state: state,
		running: (state == 'running'),
		stage: trim(read_file(p.stage)),
		log: logr.output || ''
	};
}

function caddy_job_script(p, url) {
	let s = '#!/bin/sh\n';
	s += 'J=' + shquote(p.dir) + '\n';
	s += 'echo $$ > "$J/pid"\n';
	s += 'say() { echo "== $* ==" >> "$J/log"; printf "%s\\n" "$1" > "$J/stage"; }\n';
	s += 'fail() { printf "fail:%s\\n" "$1" > "$J/state"; exit 1; }\n';
	s += 'say download\n';
	s += 'curl -fL --connect-timeout 15 --max-time 600 -o /tmp/caddy.new ' + shquote(url) + ' >> "$J/log" 2>&1 || fail download\n';
	s += '[ -s /tmp/caddy.new ] || fail download\n';
	s += 'M=$(head -c4 /tmp/caddy.new | od -An -tx1 | tr -d " \\n")\n';
	s += '[ "$M" = "7f454c46" ] || fail not_elf\n';
	s += 'chmod 755 /tmp/caddy.new\n';
	s += 'say verify\n';
	s += '/tmp/caddy.new version >> "$J/log" 2>&1 || fail bad_binary\n';
	s += '/tmp/caddy.new list-modules > /tmp/caddy.mods 2>&1 || fail list_modules\n';
	s += 'grep -qx layer4 /tmp/caddy.mods || fail no_layer4\n';
	s += 'grep -qx http.handlers.webdav /tmp/caddy.mods || fail no_webdav\n';
	s += 'say backup\n';
	s += 'cp -f ' + shquote(PROG) + ' /usr/bin/caddy.bak >> "$J/log" 2>&1 || fail backup\n';
	s += 'say install\n';
	s += 'cp -f /tmp/caddy.new /usr/bin/caddy.new >> "$J/log" 2>&1 || fail install\n';
	s += 'chmod 755 /usr/bin/caddy.new\n';
	s += 'mv -f /usr/bin/caddy.new ' + shquote(PROG) + ' || fail install\n';
	s += 'say restart\n';
	s += '/etc/init.d/caddy restart >> "$J/log" 2>&1\n';
	s += 'sleep 3\n';
	s += 'if ! pidof caddy >/dev/null; then\n';
	s += '  say rollback\n';
	s += '  cp -f /usr/bin/caddy.bak ' + shquote(PROG) + '\n';
	s += '  /etc/init.d/caddy restart >> "$J/log" 2>&1\n';
	s += '  fail restart\n';
	s += 'fi\n';
	s += 'rm -f /tmp/caddy.new /tmp/caddy.mods\n';
	s += 'printf "ok\\n" > "$J/state"\n';
	return s;
}

function luci_job_script(p, url) {
	let s = '#!/bin/sh\n';
	s += 'J=' + shquote(p.dir) + '\n';
	s += 'echo $$ > "$J/pid"\n';
	s += 'say() { echo "== $* ==" >> "$J/log"; printf "%s\\n" "$1" > "$J/stage"; }\n';
	s += 'fail() { printf "fail:%s\\n" "$1" > "$J/state"; exit 1; }\n';
	s += 'say download\n';
	s += 'curl -fsSL --connect-timeout 15 --max-time 300 -o /tmp/luci-app-caddy-latest.apk ' + shquote(url) + ' >> "$J/log" 2>&1 || fail download\n';
	s += '[ -s /tmp/luci-app-caddy-latest.apk ] || fail download\n';
	s += 'M=$(head -c3 /tmp/luci-app-caddy-latest.apk)\n';
	s += 'if [ "$M" != "ADB" ]; then\n';
	s += '  H=$(head -c2 /tmp/luci-app-caddy-latest.apk | od -An -tx1 | tr -d " \\n")\n';
	s += '  [ "$H" = "1f8b" ] || fail not_apk\n';
	s += 'fi\n';
	s += 'say verify\n';
	s += 'if curl -fsSL -m 20 -o /tmp/caddy-sums ' + shquote(REL_BASE + '/SHA256SUMS') + ' >> "$J/log" 2>&1; then\n';
	s += '  ( cd /tmp && sha256sum -c /tmp/caddy-sums >> "$J/log" 2>&1 ) || fail sha256\n';
	s += 'else\n';
	s += '  echo "SHA256SUMS unavailable, skip verify" >> "$J/log"\n';
	s += 'fi\n';
	s += 'say install\n';
	s += 'apk add --allow-untrusted --force-reinstall /tmp/luci-app-caddy-latest.apk >> "$J/log" 2>&1 || fail install\n';
	s += 'rm -f /tmp/luci-app-caddy-latest.apk /tmp/caddy-sums\n';
	s += 'say rpcd\n';
	s += 'printf "ok\\n" > "$J/state"\n';
	s += '/etc/init.d/rpcd reload >> "$J/log" 2>&1\n';
	return s;
}

function job_start(kind, url) {
	let p = job_paths(kind);
	if (!p) return { error: 'invalid job kind' };
	let st = job_status(kind);
	if (st.running) return { ok: true, reused: true, state: 'running' };

	url = trim('' + (url || ''));
	if (!match(url, /^https?:\/\/[!-~]+$/))
		return { error: '下载地址必须是 http(s) URL' };

	run('rm -rf ' + shquote(p.dir) + ' && mkdir -p ' + shquote(p.dir), 10);
	// Mark running before launch so the UI never observes a false "idle"
	// between job_start() returning and the script writing its pid.
	write_file(p.state, 'running\n');
	write_file(p.stage, 'start\n');
	let sc = (kind == 'caddy') ? caddy_job_script(p, url) : luci_job_script(p, url);
	if (!write_file(p.run, sc))
		return { error: '无法写入任务脚本' };
	run('chmod 755 ' + shquote(p.run), 5);
	let launch = '(if command -v setsid >/dev/null 2>&1; then setsid /bin/sh ' + shquote(p.run)
		+ ' </dev/null >/dev/null 2>&1 & else nohup /bin/sh ' + shquote(p.run)
		+ ' </dev/null >/dev/null 2>&1 & fi)';
	let lr = run(launch, 10);
	if (lr.rc != 0)
		return { error: '无法启动任务: ' + lr.output };
	return { ok: true, state: 'running' };
}

return {
	caddy: {
		status: {
			call: function() { return status(); }
		},
		get_config: {
			call: function() { return get_config(); }
		},
		logs: {
			// rpcd validates argument types against these defaults; the UI
			// sends a JSON number, so the default must be numeric.
			args: { tail: 200 },
			call: function(req) { return { ok: true, output: logs(req.args.tail) }; }
		},
		validate: {
			args: { config: '' },
			call: function(req) { return validate_text('' + (req.args.config || '')); }
		},
		save_config: {
			args: { config: '' },
			call: function(req) { return save_config('' + (req.args.config || '')); }
		},
		action: {
			args: { action: '' },
			call: function(req) { return action(req.args.action); }
		},
		set_autostart: {
			args: { enabled: false },
			call: function(req) { return set_autostart(req.args.enabled); }
		},
		caddy_check: {
			call: function() { return caddy_check(); }
		},
		luci_check: {
			call: function() { return luci_check(); }
		},
		job_status: {
			args: { kind: '' },
			call: function(req) { return job_status(req.args.kind); }
		},
		job_start: {
			args: { kind: '', url: '' },
			call: function(req) { return job_start(req.args.kind, req.args.url); }
		}
	}
};
