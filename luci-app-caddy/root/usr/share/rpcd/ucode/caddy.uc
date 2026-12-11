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

function shquote(s) {
	return "'" + replace('' + s, "'", "'\\''") + "'";
}

function run(cmdline, timeout) {
	timeout = timeout || 30;
	let argv = 'timeout -s KILL ' + int(timeout) + ' /bin/sh -c ' + shquote(cmdline + ' 2>&1');
	let p = null;
	try { p = fs.popen(argv, 'r'); } catch (e) { p = null; }
	if (!p)
		return { rc: -1, output: 'failed to spawn shell' };
	let out = p.read('all') || '';
	let rc = p.close();
	if (length(out) > MAX_OUT)
		out = substr(out, 0, MAX_OUT) + '\n...[truncated]';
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
		}
	}
};
