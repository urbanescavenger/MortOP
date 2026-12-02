'use strict';
'require view';
'require poll';
'require rpc';
'require uci';

const callStatus = rpc.declare({
	object: 'catstick',
	method: 'status',
	expect: {}
});

function consoleUrl() {
	const port = uci.get('catstick', 'global', 'web_port') || '17545';
	const host = window.location.hostname.indexOf(':') >= 0
		? '[' + window.location.hostname + ']' : window.location.hostname;

	return 'http://' + host + ':' + port + '/';
}

return view.extend({
	load: function() {
		return Promise.all([
			uci.load('catstick'),
			callStatus()
		]);
	},

	render: function(data) {
		const status = data[1] || {};
		const enabled = uci.get('catstick', 'global', 'web_enabled') === '1';
		const url = consoleUrl();

		const consoleNode = E('b', { style: 'color:%s'.format(status.console_running ? 'green' : 'red') },
			status.console_running ? _('RUNNING') : _('NOT RUNNING'));

		const stick = status.stick || {};
		const stickNode = E('b', { style: 'color:%s'.format(stick.configured ? 'green' : '#d0473a') },
			stick.configured ? (stick.host || '?') : _('未配置猫棒密码'));

		const openButton = E('button', {
			type: 'button',
			'class': 'btn cbi-button cbi-button-apply'
		}, _('打开猫棒控制台'));

		openButton.disabled = !enabled;
		openButton.addEventListener('click', function() {
			window.open(url, '_blank');
		});

		poll.add(function() {
			return callStatus().then(function(st) {
				st = st || {};
				consoleNode.textContent = st.console_running ? _('RUNNING') : _('NOT RUNNING');
				consoleNode.style.color = st.console_running ? 'green' : 'red';
			}).catch(function() {});
		}, 5);

		return E([], [
			E('h2', {}, _('猫棒控制台')),
			E('div', { 'class': 'cbi-section' }, [
				E('p', { 'class': 'cbi-section-descr' },
					_('独立的猫棒（8311 GPON SFP）管理控制台：查看 PON/光模块状态、猫棒系统信息、日志，以及重启猫棒等操作。本页只负责展示状态和打开控制台。')),
				E('div', { 'class': 'cbi-section' }, [
					E('p', {}, [ E('strong', {}, _('控制台服务') + ': '), consoleNode ]),
					E('p', {}, [ E('strong', {}, _('猫棒地址') + ': '), stickNode,
						enabled ? '' : '  ' + _('(控制台已停用)') ]),
					E('p', {}, [
						E('strong', {}, _('访问地址') + ': '),
						enabled ? E('code', {}, url) : E('span', {}, _('未启用'))
					]),
					E('p', {}, [ openButton ]),
					E('p', { 'class': 'muted' }, [
						_('猫棒地址、端口等在 '),
						E('a', { href: L.url('admin/services/catstick/settings') }, _('设置')),
						_(' 页面修改。控制台在局域网内免登录访问。')
					])
				])
			])
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
