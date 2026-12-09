'use strict';

// Shared 8311 cat stick access helpers for luci-app-catstick.
//
// Used by both the standalone console CGI (/www/catstick/cgi-bin/api) and the
// MQTT bridge daemon (/usr/lib/catstick/mqtt.uc). Everything here talks to the
// stick over its LAN management interface: HTTPS (LuCI pages) and ubus.

const fs = require('fs');
const uci = require('uci');

const CONFIG = 'catstick';
// The console CGI and the MQTT daemon may poll the stick concurrently; give
// the daemon its own cookie/ubus cache files via an environment tag.
const CACHE_TAG = getenv('CATSTICK_CACHE_TAG') || '';
const STICK_JAR = '/tmp/catstick-stick' + CACHE_TAG + '.jar';
const STICK_UBUS = '/tmp/catstick-stick' + CACHE_TAG + '.ubus';

function shquote(value) {
	return "'" + replace('' + value, "'", "'\\''") + "'";
}

// ucode's json() only parses; it cannot serialize. Build JSON by hand for
// the small payloads we send to the stick. (MQTT uses sprintf('%J') instead,
// which is available in current ucode builds.)
function json_str(s) {
	s = '' + s;
	s = replace(s, '\\', '\\\\');
	s = replace(s, '"', '\\"');
	s = replace(s, '\n', '\\n');
	s = replace(s, '\r', '\\r');
	s = replace(s, '\t', '\\t');
	return '"' + s + '"';
}

function json_value(v) {
	if (v == null)
		return 'null';

	let t = type(v);

	if (t == 'int' || t == 'double')
		return '' + v;

	if (t == 'bool')
		return v ? 'true' : 'false';

	if (t == 'array') {
		let parts = [];

		for (let i = 0; i < length(v); i++)
			push(parts, json_value(v[i]));

		return '[' + join(',', parts) + ']';
	}

	if (t == 'object') {
		let parts = [];

		for (let k in v)
			push(parts, json_str(k) + ':' + json_value(v[k]));

		return '{' + join(',', parts) + '}';
	}

	return json_str(v);
}

function random_token() {
	let token = replace(trim(fs.readfile('/proc/sys/kernel/random/uuid') || ''), /-/g, '');

	return token || sprintf('%d-%d', time(), int(fs.readfile('/proc/uptime') || '0'));
}

// ── stick config / http helpers ──────────────────────────────────────────

function stick_cfg() {
	let cur = uci.cursor();
	cur.load(CONFIG);

	return {
		host: cur.get(CONFIG, 'global', 'stick_host') || '192.168.11.1',
		port: int(cur.get(CONFIG, 'global', 'stick_port')) || 443,
		user: cur.get(CONFIG, 'global', 'stick_user') || 'root',
		password: cur.get(CONFIG, 'global', 'stick_password') || '',
		timeout: int(cur.get(CONFIG, 'global', 'stick_timeout')) || 8
	};
}

function stick_base() {
	let cfg = stick_cfg();
	return 'https://' + cfg.host + ':' + cfg.port;
}

function stick_timeout() {
	return stick_cfg().timeout;
}

// Run curl. Body goes to a temp file; stdout carries only the http code.
function curl(args, body_tmp) {
	let cmd = 'curl -k -sS --connect-timeout 4 -m ' + stick_timeout() + ' ' + args;

	let p = fs.popen(cmd, 'r');

	if (!p)
		return { code: -1, out: '' };

	let out = p.read('all') || '';

	return { code: p.close(), out: out };
}

// HTTP call to the stick. Returns { http, body }.
function stick_http(method, path, body, content_type) {
	let tmp = '/tmp/catstick-http-' + replace(random_token(), /-/g, '') + '.out';
	let args = '-o ' + shquote(tmp) + ' -w %{http_code}'
		+ ' -c ' + shquote(STICK_JAR) + ' -b ' + shquote(STICK_JAR)
		+ ' -X ' + method
		+ ' ' + shquote(stick_base() + path);

	if (body != null)
		args += ' -H ' + shquote('Content-Type: ' + (content_type || 'application/x-www-form-urlencoded'))
			+ ' --data-binary ' + shquote(body);

	let res = curl(args);
	let http = int(trim(res.out)) || 0;
	let out = fs.readfile(tmp) || '';

	try { fs.unlink(tmp); } catch (e) {}

	return { http: http, body: out, curl: res.code };
}

function stick_web_login(force) {
	if (!force && fs.stat(STICK_JAR))
		return true;

	let cfg = stick_cfg();

	if (!cfg.password)
		die('尚未配置猫棒密码（LuCI → 服务 → 猫棒管理 → 设置）');

	try { fs.unlink(STICK_JAR); } catch (e) {}

	let args = '-o /dev/null -w %{http_code}'
		+ ' -c ' + shquote(STICK_JAR)
		+ ' -X POST'
		+ ' --data-urlencode ' + shquote('luci_username=' + cfg.user)
		+ ' --data-urlencode ' + shquote('luci_password=' + cfg.password)
		+ ' ' + shquote(stick_base() + '/cgi-bin/luci/');

	let res = curl(args);
	let http = int(trim(res.out)) || 0;

	if (res.code != 0 || http == 0)
		die('猫棒不可达（' + stick_base() + '）');

	if (!fs.stat(STICK_JAR))
		die('猫棒登录失败：未获得会话（HTTP ' + http + '）');

	return true;
}

function stick_ubus_token() {
	let raw = fs.readfile(STICK_UBUS);

	if (raw) {
		let lines = split(trim(raw), '\n');

		if (length(lines) >= 2 && int(lines[1]) > time())
			return lines[0];
	}

	let cfg = stick_cfg();

	if (!cfg.password)
		return null;

	let body = '{"jsonrpc":"2.0","id":1,"method":"call","params":["00000000000000000000000000000000","session","login",{"username":'
		+ json_str(cfg.user) + ',"password":' + json_str(cfg.password) + '}]}';

	let resp = stick_http('POST', '/ubus', body, 'application/json');
	let token = null;

	try {
		let parsed = json(resp.body);
		token = parsed && parsed.result && parsed.result[1] && parsed.result[1].ubus_rpc_session;
	}
	catch (e) {}

	if (!token)
		return null;

	let fd = fs.open(STICK_UBUS, 'w');

	if (fd) {
		fd.write(token + '\n' + (time() + 240) + '\n');
		fd.close();
	}

	return token;
}

function stick_forget_cache() {
	try { fs.unlink(STICK_UBUS); } catch (e) {}
	try { fs.unlink(STICK_JAR); } catch (e) {}
}

// ubus JSON-RPC call on the stick; caches the session token, retries once on expiry.
function stick_ubus(object, method, args, retry) {
	let token = stick_ubus_token();

	if (!token)
		die('无法登录猫棒 ubus（请检查设置中的猫棒密码）');

	let body = '{"jsonrpc":"2.0","id":1,"method":"call","params":["'
		+ token + '","' + object + '","' + method + '",'
		+ json_value(args || {}) + ']}';

	let resp = stick_http('POST', '/ubus', body, 'application/json');
	let parsed = null;

	try { parsed = json(resp.body); } catch (e) {}

	let denied = !parsed
		|| (parsed.error != null)
		|| (parsed.result && parsed.result[0] != 0);

	if (denied && retry !== false) {
		stick_forget_cache();
		return stick_ubus(object, method, args, false);
	}

	if (!parsed)
		die('猫棒 ubus 响应解析失败');
	if (parsed.error)
		die('猫棒 ubus 错误: ' + (parsed.error.message || parsed.error.code));

	return parsed.result || [];
}

function stick_fetch_page(path) {
	stick_web_login(false);

	let res = stick_http('GET', path, null);

	if (res.http == 403 || res.http == 302 || res.http == 0) {
		stick_web_login(true);
		res = stick_http('GET', path, null);
	}

	if (res.http != 200)
		die('猫棒页面返回 HTTP ' + res.http + '：' + path);

	return res.body;
}

// POST a form to the stick with one auth retry. Returns the HTTP status.
function stick_post_form(path, entries) {
	let args = '-o /dev/null -w %{http_code}'
		+ ' -c ' + shquote(STICK_JAR) + ' -b ' + shquote(STICK_JAR)
		+ ' -X POST';

	for (let i = 0; i < length(entries); i++)
		args += ' --data-urlencode ' + shquote(entries[i][0] + '=' + entries[i][1]);

	args += ' ' + shquote(stick_base() + path);

	stick_web_login(false);

	let res = curl(args);
	let code = int(trim(res.out)) || 0;

	if (code == 0 || code == 401 || code == 403) {
		stick_web_login(true);
		res = curl(args);
		code = int(trim(res.out)) || 0;
	}

	return code;
}

// ── parsing helpers ──────────────────────────────────────────────────────

function parse_kv(text) {
	let out = {};
	let lines = split(text, '\n');

	for (let i = 0; i < length(lines); i++) {
		let m = match(lines[i], /^[ \t]*([^:]{2,64})[ \t]*:[ \t]*(.*)$/);

		if (!m)
			continue;

		let key = trim(m[1]);
		let val = trim(m[2]);

		if (key == '' || key == 'Page' || val == '')
			continue;

		out[key] = val;
	}

	return out;
}

function first_float(s) {
	let m = match('' + (s || ''), /-?[0-9]+(\.[0-9]+)?/);

	return m ? +m[0] : null;
}

function pon_endpoint(name) {
	return stick_fetch_page('/cgi-bin/luci/admin/8311/pontop/' + name);
}

function collect_overview() {
	let data = {};

	let board = stick_ubus('system', 'board', {});
	data.board = (board && board[1]) ? board[1] : {};

	let info = stick_ubus('system', 'info', {});
	data.info = (info && info[1]) ? info[1] : {};

	data.pon = parse_kv(pon_endpoint('status'));

	let optical_raw = parse_kv(pon_endpoint('optical'));
	data.optical = {
		raw: optical_raw,
		temperature_c: first_float(optical_raw['Optical transceiver temperature']),
		voltage_v: first_float(optical_raw['Transceiver supply voltage']),
		bias_ma: first_float(optical_raw['Transmit bias current']),
		tx_dbm: first_float(optical_raw['Transmit power']),
		rx_dbm: first_float(optical_raw['Receive power']),
		rx_status: optical_raw['Receiver status'] || '',
		tx_status: optical_raw['Transmitter status'] || ''
	};

	let sfp = parse_kv(pon_endpoint('optical_info'));
	data.sfp = {
		raw: sfp,
		vendor: sfp['Vendor name'] || '',
		part: sfp['Part number'] || '',
		serial: sfp['Serial number'] || '',
		date: sfp['Date code'] || '',
		wavelength: sfp['Wavelength'] || '',
		revision: sfp['Revision'] || ''
	};

	data.cap = parse_kv(pon_endpoint('cap'));

	let fec = parse_kv(pon_endpoint('fec'));
	data.fec = {
		raw: fec,
		bip: first_float(fec['BIP errors']),
		total: first_float(fec['Total FEC codewords']),
		corrected: first_float(fec['Corrected FEC codewords']),
		uncorrected: first_float(fec['Uncorrected FEC codewords']),
		errored_seconds: first_float(fec['FEC errored seconds'])
	};

	let alarms_txt = pon_endpoint('alarms');
	let alarms = [];
	let alarm_lines = split(alarms_txt, '\n');

	for (let i = 0; i < length(alarm_lines); i++) {
		let l = trim(alarm_lines[i]);

		if (l == '' || index(l, 'Page:') == 0 || index(l, 'Alarm type') == 0)
			continue;

		push(alarms, l);
	}

	data.alarms = alarms;
	data.fetched = time();

	return data;
}

return {
	cfg: stick_cfg,
	base: stick_base,
	timeout: stick_timeout,
	http: stick_http,
	web_login: stick_web_login,
	ubus: stick_ubus,
	fetch_page: stick_fetch_page,
	post_form: stick_post_form,
	forget_cache: stick_forget_cache,
	json_str: json_str,
	json_value: json_value,
	parse_kv: parse_kv,
	first_float: first_float,
	collect_overview: collect_overview
};
