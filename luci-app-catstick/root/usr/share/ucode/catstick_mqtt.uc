'use strict';

// MQTT configuration and publishing helpers for luci-app-catstick.
//
// Publishing is done by invoking mosquitto_pub once per message. That keeps
// the bridge dependency-free (no long-lived MQTT socket code in ucode) at the
// cost of one short-lived process per publish, which is negligible at the
// default 30 second interval.

const fs = require('fs');
const uci = require('uci');

const CONFIG = 'catstick';
const SECTION = 'mqtt';

// mosquitto_pub has no connect timeout of its own; a dead broker would
// otherwise block the poll loop on the kernel TCP timeout.
const HAVE_TIMEOUT = (system('command -v timeout >/dev/null 2>&1') == 0);

function shquote(value) {
	return "'" + replace('' + value, "'", "'\\''") + "'";
}

function clean_topic(value, fallback) {
	let topic = trim('' + (value || ''));

	topic = replace(topic, /^\/+/, '');
	topic = replace(topic, /\/+$/, '');

	return topic || fallback;
}

function cfg() {
	let c = {
		enabled: false,
		host: '',
		port: 0,
		tls: false,
		insecure: false,
		cafile: '',
		username: '',
		password: '',
		client_id: 'catstick',
		topic: 'catstick',
		interval: 30,
		retain: true,
		ha_discovery: false,
		ha_prefix: 'homeassistant',
		device_name: '猫棒'
	};

	try {
		let cur = uci.cursor();
		cur.load(CONFIG);

		let get = function(key) {
			return cur.get(CONFIG, SECTION, key);
		};

		c.enabled = get('enabled') == '1';
		c.host = trim('' + (get('host') || ''));
		c.tls = get('tls') == '1';
		c.port = int(get('port')) || (c.tls ? 8883 : 1883);
		c.insecure = get('insecure') == '1';
		c.cafile = trim('' + (get('cafile') || ''));
		c.username = '' + (get('username') || '');
		c.password = '' + (get('password') || '');
		c.client_id = trim('' + (get('client_id') || '')) || 'catstick';
		c.topic = clean_topic(get('topic'), 'catstick');
		c.interval = int(get('interval')) || 30;
		c.retain = (get('retain') != '0');
		c.ha_discovery = get('ha_discovery') == '1';
		c.ha_prefix = clean_topic(get('ha_prefix'), 'homeassistant');
		c.device_name = trim('' + (get('device_name') || '')) || '猫棒';
	}
	catch (e) {}

	if (c.interval < 5)
		c.interval = 5;
	if (c.interval > 3600)
		c.interval = 3600;
	if (!c.port)
		c.port = c.tls ? 8883 : 1883;

	c.node = replace(c.client_id, /[^A-Za-z0-9_-]+/g, '_') || 'catstick';

	return c;
}

function base(c) {
	return c.topic;
}

function availability_topic(c) {
	return base(c) + '/availability';
}

function state_topic(c) {
	return base(c) + '/state';
}

// Publish one message. Returns { ok: bool, error: string }.
function publish(c, topic, message, retain, qos) {
	if (!c.host)
		return { ok: false, error: '未设置 MQTT 服务器地址' };

	let args = (HAVE_TIMEOUT ? 'timeout 10 ' : '') + 'mosquitto_pub -h '
		+ shquote(c.host) + ' -p ' + c.port;

	if (c.client_id)
		args += ' -i ' + shquote(c.client_id);
	if (c.username)
		args += ' -u ' + shquote(c.username);
	if (c.password)
		args += ' -P ' + shquote(c.password);

	if (c.tls) {
		if (c.cafile)
			args += ' --cafile ' + shquote(c.cafile);
		if (c.insecure)
			args += ' --insecure';
	}

	if (retain)
		args += ' -r';

	args += ' -q ' + (qos || 0) + ' -t ' + shquote(topic) + ' -m ' + shquote(message);

	let p = fs.popen(args + ' 2>&1', 'r');

	if (!p)
		return { ok: false, error: '无法执行 mosquitto_pub' };

	let out = trim(p.read('all') || '');
	let rc = p.close();

	if (rc != 0)
		return { ok: false, error: out || ('mosquitto_pub 退出码 ' + rc) };

	return { ok: true, error: '' };
}

// Publish a one-off test message so the LuCI settings page can verify the
// broker address and credentials without waiting for the next poll cycle.
function test(c) {
	let topic = base(c) + '/test';
	let payload = sprintf('%J', {
		source: 'catstick',
		test: true,
		ts: time()
	});

	let res = publish(c, topic, payload, false);

	return { ok: res.ok, error: res.error, topic: topic };
}

return {
	cfg: cfg,
	base: base,
	availability_topic: availability_topic,
	state_topic: state_topic,
	publish: publish,
	test: test
};
