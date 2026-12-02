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

		return m.render();
	}
});
