#!/usr/bin/env ucode
'use strict';

// MQTT bridge for the 8311 GPON cat stick.
//
// Started by /etc/init.d/catstick-mqtt (procd). Every mqtt.interval seconds it
// polls the stick through the same helpers the standalone console uses and
// publishes the key metrics as JSON to <topic>/state. Optionally it also
// publishes Home Assistant MQTT discovery configs.

const stick = require('catstick_stick');
const mqtt = require('catstick_mqtt');
const uloop = require('uloop');

const cfg = mqtt.cfg();

if (!cfg.enabled) {
	print('catstick-mqtt: disabled in /etc/config/catstick\n');
	exit(0);
}

if (!cfg.host) {
	print('catstick-mqtt: no broker host configured\n');
	exit(0);
}

const DISCOVERY_REFRESH = 300;

let stopping = false;
let online = false;
let discovery_done = false;
let last_discovery = 0;
let last_error = null;

function log(msg) {
	print('catstick-mqtt: ' + msg + '\n');
}

function note_error(msg) {
	if (msg != last_error) {
		log(msg);
		last_error = msg;
	}
}

function note_ok() {
	if (last_error != null) {
		log('已恢复');
		last_error = null;
	}
}

function put(dst, key, value) {
	if (value == null)
		return;

	if (type(value) == 'string' && value == '')
		return;

	dst[key] = value;
}

function build_state(d) {
	let pon = d.pon || {};
	let opt = d.optical || {};
	let fec = d.fec || {};
	let board = d.board || {};
	let info = d.info || {};
	let sfp = d.sfp || {};

	let state = { online: true, ts: time() };

	let p = {};
	put(p, 'ploam', pon['PON PLOAM Status']);
	put(p, 'onu_auth', pon['ONU Authentication Status']);
	put(p, 'fec_up', pon['FEC upstream']);
	put(p, 'fec_down', pon['FEC downstream']);
	state.pon = p;

	let o = {};
	put(o, 'rx_dbm', opt.rx_dbm);
	put(o, 'tx_dbm', opt.tx_dbm);
	put(o, 'bias_ma', opt.bias_ma);
	put(o, 'temperature_c', opt.temperature_c);
	put(o, 'voltage_v', opt.voltage_v);
	put(o, 'rx_status', opt.rx_status);
	put(o, 'tx_status', opt.tx_status);
	state.optical = o;

	let f = {};
	put(f, 'bip', fec.bip);
	put(f, 'corrected', fec.corrected);
	put(f, 'uncorrected', fec.uncorrected);
	put(f, 'errored_seconds', fec.errored_seconds);
	state.fec = f;

	state.alarm_count = length(d.alarms || []);
	state.alarms = d.alarms || [];

	let sys = {};
	put(sys, 'model', board.model);
	put(sys, 'hostname', board.hostname);
	put(sys, 'firmware', board.release ? board.release.version : null);
	put(sys, 'uptime', info.uptime);

	if (info.memory) {
		put(sys, 'memory_total', info.memory.total);
		put(sys, 'memory_free',
			(info.memory.free || 0) + (info.memory.cached || 0) + (info.memory.buffered || 0));
	}

	state.system = sys;

	let s = {};
	put(s, 'vendor', sfp.vendor);
	put(s, 'part', sfp.part);
	put(s, 'serial', sfp.serial);
	put(s, 'wavelength', sfp.wavelength);
	state.sfp = s;

	return state;
}

function device_info(d) {
	let board = d.board || {};
	let sfp = d.sfp || {};

	let dev = {
		identifiers: [ 'catstick_' + cfg.node ],
		name: cfg.device_name,
		manufacturer: '8311 / MaxLinear'
	};

	put(dev, 'model', board.model || 'PRX126');

	if (board.release && board.release.version)
		dev.sw_version = board.release.version;

	if (sfp.serial)
		dev.serial_number = sfp.serial;

	return dev;
}

function discovery_entity(dev, key, name, template, extra) {
	let conf = {
		name: name,
		unique_id: 'catstick_' + cfg.node + '_' + key,
		state_topic: mqtt.state_topic(cfg),
		value_template: template,
		availability_topic: mqtt.availability_topic(cfg),
		payload_available: 'online',
		payload_not_available: 'offline',
		expire_after: (cfg.interval * 3 > 60) ? cfg.interval * 3 : 60,
		device: dev
	};

	if (extra) {
		for (let k in extra)
			conf[k] = extra[k];
	}

	return conf;
}

function publish_discovery(d) {
	let dev = device_info(d);
	let ok = true;

	let sensors = [
		{ key: 'pon_state', name: 'PON 状态', tpl: '{{ value_json.pon.ploam }}',
			extra: { icon: 'mdi:lan-connect' } },
		{ key: 'onu_auth', name: 'ONU 认证状态', tpl: '{{ value_json.pon.onu_auth }}',
			extra: { icon: 'mdi:shield-check' } },
		{ key: 'rx_power', name: 'RX 光功率', tpl: '{{ value_json.optical.rx_dbm }}',
			extra: { unit_of_measurement: 'dBm', device_class: 'signal_strength',
				state_class: 'measurement', icon: 'mdi:download-network' } },
		{ key: 'tx_power', name: 'TX 光功率', tpl: '{{ value_json.optical.tx_dbm }}',
			extra: { unit_of_measurement: 'dBm', device_class: 'signal_strength',
				state_class: 'measurement', icon: 'mdi:upload-network' } },
		{ key: 'temperature', name: '光模块温度', tpl: '{{ value_json.optical.temperature_c }}',
			extra: { unit_of_measurement: '°C', device_class: 'temperature',
				state_class: 'measurement' } },
		{ key: 'voltage', name: '光模块电压', tpl: '{{ value_json.optical.voltage_v }}',
			extra: { unit_of_measurement: 'V', device_class: 'voltage',
				state_class: 'measurement' } },
		{ key: 'bias', name: '激光偏置电流', tpl: '{{ value_json.optical.bias_ma }}',
			extra: { unit_of_measurement: 'mA', device_class: 'current',
				state_class: 'measurement' } },
		{ key: 'fec_corrected', name: 'FEC 已纠正码字', tpl: '{{ value_json.fec.corrected }}',
			extra: { state_class: 'total_increasing', entity_category: 'diagnostic' } },
		{ key: 'fec_uncorrected', name: 'FEC 不可纠正码字', tpl: '{{ value_json.fec.uncorrected }}',
			extra: { state_class: 'total_increasing', entity_category: 'diagnostic' } },
		{ key: 'fec_bip', name: 'BIP 错误', tpl: '{{ value_json.fec.bip }}',
			extra: { state_class: 'total_increasing', entity_category: 'diagnostic' } },
		{ key: 'fec_errored_seconds', name: 'FEC 错误秒', tpl: '{{ value_json.fec.errored_seconds }}',
			extra: { state_class: 'total_increasing', entity_category: 'diagnostic' } },
		{ key: 'alarm_count', name: '活动告警数', tpl: '{{ value_json.alarm_count }}',
			extra: { state_class: 'measurement', icon: 'mdi:alert-circle-outline' } },
		{ key: 'alarms', name: '活动告警', tpl: "{{ value_json.alarms | join('; ') }}",
			extra: { icon: 'mdi:alert', entity_category: 'diagnostic' } },
		{ key: 'uptime', name: '运行时间', tpl: '{{ value_json.system.uptime }}',
			extra: { unit_of_measurement: 's', device_class: 'duration',
				state_class: 'total_increasing', entity_category: 'diagnostic' } }
	];

	for (let i = 0; i < length(sensors); i++) {
		let s = sensors[i];
		let conf = discovery_entity(dev, s.key, s.name, s.tpl, s.extra);
		let topic = cfg.ha_prefix + '/sensor/' + cfg.node + '/' + s.key + '/config';
		let res = mqtt.publish(cfg, topic, sprintf('%J', conf), true, 1);

		if (!res.ok) {
			note_error('发布 HA 发现配置失败 (' + s.key + '): ' + res.error);
			ok = false;
		}
	}

	let online_conf = discovery_entity(dev, 'online', '在线',
		"{{ 'ON' if value_json.online else 'OFF' }}",
		{ device_class: 'connectivity', entity_category: 'diagnostic' });

	let topic = cfg.ha_prefix + '/binary_sensor/' + cfg.node + '/online/config';
	let res = mqtt.publish(cfg, topic, sprintf('%J', online_conf), true, 1);

	if (!res.ok) {
		note_error('发布 HA 发现配置失败 (online): ' + res.error);
		ok = false;
	}

	return ok;
}

function tick() {
	let d = null;
	let err = null;

	try {
		d = stick.collect_overview();
	}
	catch (e) {
		err = '' + e;
	}

	let payload;

	if (err) {
		payload = sprintf('%J', { online: false, ts: time(), error: err });
	}
	else {
		payload = sprintf('%J', build_state(d));
	}

	let res = mqtt.publish(cfg, mqtt.state_topic(cfg), payload, cfg.retain);

	if (!res.ok) {
		note_error('发布状态失败: ' + res.error);
		return;
	}

	if (err)
		note_error('猫棒不可达: ' + err);
	else
		note_ok();

	// Refresh availability on every cycle: retained messages are lost when the
	// broker restarts, and this also acts as the bridge heartbeat.
	let ares = mqtt.publish(cfg, mqtt.availability_topic(cfg), 'online', true);

	if (!ares.ok) {
		note_error('发布 availability 失败: ' + ares.error);
		return;
	}

	online = true;

	// Republish discovery periodically: retained configs survive an HA restart,
	// but are lost if the broker restarts. This also covers HA's birth message
	// without having to subscribe to it.
	if (!err && cfg.ha_discovery) {
		let now = time();

		if (!discovery_done || now - last_discovery >= DISCOVERY_REFRESH) {
			let first = !discovery_done;

			if (publish_discovery(d)) {
				discovery_done = true;
				last_discovery = now;

				if (first)
					log('已发布 Home Assistant MQTT 发现配置');
			}
		}
	}
}

function stop() {
	if (stopping)
		return;

	stopping = true;

	if (online)
		mqtt.publish(cfg, mqtt.availability_topic(cfg), 'offline', true);

	uloop.end();
}

uloop.init();

if (uloop.signal != null) {
	uloop.signal('SIGTERM', stop);
	uloop.signal('SIGINT', stop);
}

log('启动：每 ' + cfg.interval + ' 秒发布到 ' + mqtt.base(cfg) + '/state'
	+ '（' + cfg.host + ':' + cfg.port + '）');

let ticker = uloop.interval(cfg.interval * 1000, tick);
tick();
uloop.run();
