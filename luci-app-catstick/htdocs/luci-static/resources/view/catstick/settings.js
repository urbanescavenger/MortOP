'use strict';
'require view';
'require form';
'require rpc';
'require ui';
'require uci';

const callTest = rpc.declare({
	object: 'catstick',
	method: 'test',
	expect: {}
});

const callMqttTest = rpc.declare({
	object: 'catstick',
	method: 'mqtt_test',
	expect: {}
});

return view.extend({
	load: function() {
		return uci.load('catstick');
	},

	render: function() {
		let m, s, o;

		m = new form.Map('catstick', _('猫棒管理设置'),
			_('管理 MortOP 连接的 8311 固件 GPON SFP 光猫棒（如 PRX126/WAS-110）。猫棒通过 eth1 上的专用管理口通信；控制台是独立的网页端，与 LuCI 使用不同的账号。'));

		s = m.section(form.NamedSection, 'global', 'global', _('猫棒连接'));
		s.addremove = false;

		o = s.option(form.Value, 'stick_host', _('猫棒地址'),
			_('猫棒管理网口的 IP 地址（8311 固件默认 192.168.11.1）。'));
		o.datatype = 'ipaddr';
		o.rmempty = false;

		o = s.option(form.Value, 'stick_port', _('猫棒端口'));
		o.datatype = 'port';
		o.default = '443';
		o.rmempty = false;

		o = s.option(form.Value, 'stick_user', _('猫棒用户名'));
		o.default = 'root';
		o.rmempty = false;

		o = s.option(form.Value, 'stick_password', _('猫棒密码'),
			_('猫棒 LuCI/ubus 的密码，明文保存在 /etc/config/catstick（仅 root 可读）。留空表示保持不变。'));
		o.password = true;
		o.placeholder = _('已设置，留空则不修改');
		o.rmempty = false;
		// LuCI 默认会在留空时删除该配置项；这里改为“留空 = 不修改”。
		o.write = function(section_id, value) {
			if (value && value.length)
				return uci.set('catstick', section_id, 'stick_password', value);
			return Promise.resolve();
		};
		o.remove = function() {};

		o = s.option(form.Value, 'stick_timeout', _('请求超时（秒）'),
			_('访问猫棒的每次 HTTP 请求超时时间。'));
		o.datatype = 'uinteger';
		o.default = '8';

		o = s.option(form.Button, '_test', _('测试连接'));
		o.inputtitle = _('测试连接');
		o.inputstyle = 'apply';
		o.description = _('登录猫棒并读取系统信息，验证地址、密码是否正确。');
		o.onclick = function() {
			const btn = this;
			btn.disabled = true;
			btn.value = _('测试中…');
			return callTest().then(function(res) {
				res = res || {};
				if (res.reachable && res.login_ok) {
					ui.addNotification(null, E('p', {},
						_('连接成功') + (res.model ? ': ' + res.model : '') +
						(res.firmware ? '（固件 ' + res.firmware + '）' : '')), 'info');
				} else if (res.reachable) {
					ui.addNotification(null, E('p', {}, _('猫棒可达，但登录失败：请检查用户名和密码。')), 'warning');
				} else {
					ui.addNotification(null, E('p', {}, _('无法连接猫棒，请检查地址、端口和 eth1 管理口。')), 'danger');
				}
			}).catch(function(e) {
				ui.addNotification(null, E('p', {}, _('测试失败: ') + e.message), 'danger');
			}).finally(function() {
				btn.disabled = false;
				btn.value = _('测试连接');
			});
		};

		s = m.section(form.NamedSection, 'global', 'global', _('独立控制台'));
		s.addremove = false;

		o = s.option(form.Flag, 'web_enabled', _('启用猫棒控制台'),
			_('在独立端口上提供猫棒管理控制台（含PON/光功率/日志/重启等功能）。'));
		o.default = o.disabled;
		o.rmempty = false;

		o = s.option(form.Value, 'web_port', _('控制台端口'),
			_('默认 17545，避开 LuCI (80/443) 和 CFPick 控制台 (17544)。'));
		o.datatype = 'port';
		o.default = '17545';
		o.rmempty = false;

		o = s.option(form.Value, 'web_bind', _('监听地址'),
			_('0.0.0.0 表示监听所有接口（仅本机执行生效；WAN 侧访问由防火墙控制）。'));
		o.default = '0.0.0.0';
		o.rmempty = false;

		o = s.option(form.DummyValue, '_note', _('访问方式'),
			_('控制台在局域网内免登录直接访问，同一 LAN 内任何人都能打开并操作（含重启猫棒）。请勿映射到 WAN。如需恢复登录保护，可在 /etc/config/catstick 中设置 web_password（sha256 加盐格式，与 web_user 一起生效）。'));

		s = m.section(form.NamedSection, 'mqtt', 'mqtt', _('MQTT 转发'),
			_('把猫棒的实时关键数据（PON 状态、光功率、温度、电压、偏置电流、FEC 统计、活动告警）以 JSON 发布到 MQTT 服务器，可选自动发现到 Home Assistant。'));
		s.addremove = false;

		o = s.option(form.Flag, 'enabled', _('启用 MQTT 转发'),
			_('启用后后台服务会按设定间隔轮询猫棒并发布数据。'));
		o.default = o.disabled;
		o.rmempty = false;

		o = s.option(form.Value, 'host', _('MQTT 服务器'),
			_('broker 的 IP 地址或域名。'));
		o.datatype = 'host';
		o.rmempty = false;
		o.depends('enabled', '1');

		o = s.option(form.Value, 'port', _('端口'),
			_('通常为 1883（明文）或 8883（TLS）。'));
		o.datatype = 'port';
		o.default = '1883';
		o.rmempty = false;
		o.depends('enabled', '1');

		o = s.option(form.Flag, 'tls', _('使用 TLS'),
			_('启用 MQTT over TLS。使用自签证书时通常还需要在下方勾选“跳过证书校验”或填写 CA 证书。'));
		o.default = o.disabled;
		o.rmempty = false;
		o.depends('enabled', '1');

		o = s.option(form.Value, 'cafile', _('CA 证书文件'),
			_('可选。用于校验 broker 证书的 CA 文件路径，例如 /etc/ssl/certs/ca-certificates.crt。'));
		o.depends({ enabled: '1', tls: '1' });

		o = s.option(form.Flag, 'insecure', _('跳过证书校验'),
			_('不校验 broker 证书（自签证书场景）。会降低连接安全性。'));
		o.default = o.disabled;
		o.rmempty = false;
		o.depends({ enabled: '1', tls: '1' });

		o = s.option(form.Value, 'username', _('用户名'),
			_('可选。MQTT 服务器认证用户名。'));
		o.depends('enabled', '1');

		o = s.option(form.Value, 'password', _('密码'),
			_('MQTT 服务器认证密码，明文保存在 /etc/config/catstick（仅 root 可读）。留空表示保持不变。'));
		o.password = true;
		o.placeholder = _('已设置，留空则不修改');
		o.depends('enabled', '1');
		o.write = function(section_id, value) {
			if (value && value.length)
				return uci.set('catstick', section_id, 'password', value);
			return Promise.resolve();
		};
		o.remove = function() {};

		o = s.option(form.Value, 'client_id', _('客户端 ID'),
			_('MQTT 客户端标识，同时用于 Home Assistant 实体的唯一 ID。多根猫棒请设置为不同值。'));
		o.default = 'catstick';
		o.rmempty = false;
		o.depends('enabled', '1');

		o = s.option(form.Value, 'topic', _('主题前缀'),
			_('状态发布到 <主题前缀>/state，可用性发布到 <主题前缀>/availability，测试消息发布到 <主题前缀>/test。'));
		o.default = 'catstick';
		o.rmempty = false;
		o.depends('enabled', '1');

		o = s.option(form.Value, 'interval', _('发布间隔（秒）'),
			_('轮询猫棒并发布数据的间隔，范围 5–3600 秒。间隔越短对猫棒和 broker 的压力越大。'));
		o.datatype = 'range(5,3600)';
		o.default = '30';
		o.rmempty = false;
		o.depends('enabled', '1');

		o = s.option(form.Flag, 'retain', _('保留状态消息'),
			_('以 retained 方式发布状态，新订阅者能立即收到最后一次数据。'));
		o.default = o.enabled;
		o.rmempty = false;
		o.depends('enabled', '1');

		o = s.option(form.Flag, 'ha_discovery', _('Home Assistant 自动发现'),
			_('向 Home Assistant 的 MQTT 自动发现主题发布传感器配置（需要 broker 与 HA 的 MQTT 集成共用）。'));
		o.default = o.disabled;
		o.rmempty = false;
		o.depends('enabled', '1');

		o = s.option(form.Value, 'ha_prefix', _('自动发现前缀'),
			_('Home Assistant 的 MQTT 自动发现前缀，默认 homeassistant。'));
		o.default = 'homeassistant';
		o.rmempty = false;
		o.depends({ enabled: '1', ha_discovery: '1' });

		o = s.option(form.Value, 'device_name', _('设备名称'),
			_('在 Home Assistant 中显示的名称。'));
		o.default = _('猫棒');
		o.rmempty = false;
		o.depends({ enabled: '1', ha_discovery: '1' });

		o = s.option(form.Button, '_mqtt_test', _('测试发布'));
		o.inputtitle = _('发布测试消息');
		o.inputstyle = 'apply';
		o.description = _('请先“保存并应用”，再点击测试。会向 <主题前缀>/test 发布一条消息，用于验证服务器地址、认证和 TLS 设置。');
		o.depends('enabled', '1');
		o.onclick = function() {
			const btn = this;
			btn.disabled = true;
			btn.value = _('发布中…');
			return callMqttTest().then(function(res) {
				res = res || {};
				if (res.ok) {
					ui.addNotification(null, E('p', {},
						_('测试消息已发布到 ') + (res.topic || '')), 'info');
				} else {
					ui.addNotification(null, E('p', {},
						_('MQTT 测试失败: ') + (res.error || _('未知错误'))), 'danger');
				}
			}).catch(function(e) {
				ui.addNotification(null, E('p', {}, _('MQTT 测试失败: ') + e.message), 'danger');
			}).finally(function() {
				btn.disabled = false;
				btn.value = _('发布测试消息');
			});
		};

		o = s.option(form.DummyValue, '_mqtt_note', _('数据格式'),
			_('状态消息是一个 JSON 对象，包含 pon（PON 状态/ONU 认证/FEC 开关）、optical（rx_dbm/tx_dbm/temperature_c/voltage_v/bias_ma）、fec（bip/corrected/uncorrected/errored_seconds）、alarm_count、alarms、system 和 sfp 字段。猫棒不可达时会发布 {"online":false,"error":"..."}。'));

		return m.render();
	}
});
