'use strict';

// rpcd plugin for luci-app-catstick.
// Deliberately tiny: everything heavy happens in the standalone console.

const fs = require('fs');
const uci = require('uci');

const CONFIG = 'catstick';

function stick_config() {
	let cfg = { host: '192.168.11.1', port: 443, user: 'root', password: '' };

	try {
		let cur = uci.cursor();
		cur.load(CONFIG);
		cfg.host = cur.get(CONFIG, 'global', 'stick_host') || cfg.host;
		cfg.port = int(cur.get(CONFIG, 'global', 'stick_port')) || cfg.port;
		cfg.user = cur.get(CONFIG, 'global', 'stick_user') || cfg.user;
		cfg.password = cur.get(CONFIG, 'global', 'stick_password') || '';
	}
	catch (e) {}

	return cfg;
}

function shell_quote(value) {
	return "'" + replace('' + value, "'", "'\\''") + "'";
}

function curl_json(args) {
	let p = fs.popen('curl ' + args, 'r');

	if (!p)
		return null;

	let out = p.read('all') || '';
	let rc = p.close();

	if (rc != 0 && out == '')
		return null;

	return out;
}

// Probe the stick: is the web/ubus endpoint alive (any HTTP response counts),
// and can we log in and read system board?
function stick_probe() {
	let cfg = stick_config();

	let result = {
		configured: cfg.password != '',
		host: cfg.host,
		port: cfg.port,
		reachable: false
	};

	let base = 'https://' + cfg.host + ':' + cfg.port;
	let probe = curl_json('-k -sS -o /dev/null -w "%{http_code}" --connect-timeout 3 -m 5 ' + shell_quote(base + '/ubus'));

	let code = int(trim(probe || '0')) || 0;
	result.reachable = (code >= 200 && code < 500);
	result.http_code = code;

	if (!result.reachable || !result.configured)
		return result;

	// Try a ubus login + system board read for a real sanity check.
	let body = '{"jsonrpc":"2.0","id":1,"method":"call","params":["00000000000000000000000000000000","session","login",{"username":"'
		+ replace(cfg.user, /["\\]/g, '\\$&') + '","password":"'
		+ replace(cfg.password, /["\\]/g, '\\$&') + '"}]}';
	let login = curl_json('-k -sS -X POST -H ' + shell_quote('Content-Type: application/json')
		+ ' --data-binary ' + shell_quote(body) + ' -m 5 ' + shell_quote(base + '/ubus'));

	let parsed = null;

	try { parsed = json(login); } catch (e) {}

	let token = null;

	if (parsed && parsed.result && parsed.result[1])
		token = parsed.result[1].ubus_rpc_session || null;

	if (!token) {
		result.login_ok = false;
		return result;
	}

	result.login_ok = true;

	let board_body = '{"jsonrpc":"2.0","id":2,"method":"call","params":["' + token
		+ '","system","board",{}]}';
	let board_raw = curl_json('-k -sS -X POST -H ' + shell_quote('Content-Type: application/json')
		+ ' --data-binary ' + shell_quote(board_body) + ' -m 5 ' + shell_quote(base + '/ubus'));

	try {
		let board = json(board_raw);
		let data = board && board.result && board.result[1];

		if (data) {
			result.model = data.model || '';
			result.hostname = data.hostname || '';
			result.firmware = (data.release && data.release.version) ? data.release.version : '';
		}
	}
	catch (e) {}

	return result;
}

function console_running() {
	// procd instance for catstick-web always runs uhttpd with our docroot.
	return system("pgrep -f 'uhttpd.*catstick' >/dev/null 2>&1") == 0;
}

function web_enabled() {
	let cur = uci.cursor();
	cur.load(CONFIG);
	return cur.get(CONFIG, 'global', 'web_enabled') == '1';
}

function mqtt_config() {
	let cur = uci.cursor();
	cur.load(CONFIG);

	return {
		enabled: cur.get(CONFIG, 'mqtt', 'enabled') == '1',
		host: cur.get(CONFIG, 'mqtt', 'host') || ''
	};
}

function mqtt_running() {
	return system("pgrep -f 'catstick/mqtt.uc' >/dev/null 2>&1") == 0;
}

function status() {
	let cfg = stick_config();
	let mqtt = mqtt_config();
	return {
		console_running: console_running(),
		web_enabled: web_enabled(),
		stick: {
			host: cfg.host,
			port: cfg.port,
			configured: cfg.password != ''
		},
		mqtt: {
			enabled: mqtt.enabled,
			host: mqtt.host,
			running: mqtt_running()
		}
	};
}

// Publish a one-off test message so the settings page can validate the
// broker address and credentials without waiting for the poll cycle.
function mqtt_test() {
	try {
		let mqtt = require('catstick_mqtt');
		return mqtt.test(mqtt.cfg());
	}
	catch (e) {
		return { ok: false, error: '' + e, topic: '' };
	}
}

return {
	catstick: {
		status: {
			call: function() {
				return status();
			}
		},
		test: {
			call: function() {
				return stick_probe();
			}
		},
		mqtt_test: {
			call: function() {
				return mqtt_test();
			}
		}
	}
};
