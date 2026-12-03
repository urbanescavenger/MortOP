'use strict';
'require view';
'require rpc';
'require ui';

// shared compact table styling (passwall-style density)
var COMPACT_CSS = '.dockermort .cbi-section { overflow-x:auto; -webkit-overflow-scrolling:touch; }'
	+ '.dockermort table.table { width:100%; min-width:640px; table-layout:auto; }'
	+ '.dockermort table.table td, .dockermort table.table th {'
	+ '  padding:3px 8px !important; font-size:12px !important; vertical-align:middle;'
	+ '  white-space:nowrap;'
	+ '}'
	+ '.dockermort .cbi-button { padding:1px 8px !important; font-size:11px !important; line-height:1.6 !important; }'
	+ '.dockermort h2 { margin:0.5em 0 0.6em; font-size:18px; }'
	+ '.dockermort h3 { margin:0.2em 0; font-size:15px; }'
	+ '@media (max-width: 700px) {'
	+ '  .dockermort table.table td, .dockermort table.table th { padding:3px 6px !important; font-size:11px !important; }'
	+ '  .dockermort table.table { min-width:560px; }'
	+ '  .dockermort .md-label { width:96px; }'
	+ '  .dockermort h2 { font-size:16px; }'
	+ '}';

var callNetHealth = rpc.declare({ object: 'dockermort', method: 'networks_health', expect: {} });

function notify(msg, level) {
	ui.addNotification(null, E('p', {}, msg), level || 'info');
}

return view.extend({

	render: function() {
		var self = this;

		var tbody = E('tbody', {}, [
			E('tr', { 'class': 'tr' }, [ E('td', { 'class': 'td', colspan: 6 }, '加载中…') ])
		]);

		this.refresh = function() {
			callNetHealth().then(function(res) {
				while (tbody.firstChild) tbody.removeChild(tbody.firstChild);
				var list = (res && res.networks) || [];
				if (res && res.error) {
					notify('网络列表获取失败: ' + res.error, 'danger');
					return;
				}
				list.forEach(function(n) {
					var stateCell;
					if (n.up === null || n.up === undefined)
						stateCell = E('span', { style: 'opacity:.6' }, n.driver === 'host' ? 'host 网络' : '—');
					else if (n.up && n.carrier !== false)
						stateCell = E('span', { style: 'color:#2e9e5b' }, 'UP');
					else if (n.up)
						stateCell = E('span', { style: 'color:#c8a020' }, 'UP 无载波');
					else
						stateCell = E('span', { style: 'color:#c0504d;font-weight:bold' }, 'DOWN');

					tbody.appendChild(E('tr', { 'class': 'tr' }, [
						E('td', { 'class': 'td' }, [
							E('strong', {}, n.name),
							E('br'),
							E('span', { style: 'font-size:11px;opacity:.6' }, n.driver)
						]),
						E('td', { 'class': 'td', style: 'font-size:12px;font-family:monospace' }, n.bridge || '—'),
						E('td', { 'class': 'td' }, [ stateCell ]),
						E('td', { 'class': 'td', style: 'font-family:monospace;font-size:12px' }, n.addr || '无'),
						E('td', { 'class': 'td', style: 'font-size:12px' }, n.subnet || '—'),
						E('td', { 'class': 'td' }, String(n.containers))
					]));
				});
			}).catch(function(e) { notify('网络列表获取失败: ' + e, 'danger'); });
		};

		this.refresh();

		return E('div', { 'class': 'dockermort cbi-map' }, [ E('style', {}, COMPACT_CSS),
			E('h2', {}, '网络'),
			E('div', { 'class': 'cbi-section' }, [
				E('p', { style: 'opacity:.75;margin-top:0' },
					'自定义 bridge 由 dockerd 创建(br-xxxx),状态正常为 UP;默认 bridge(docker0)由 netifd 接管,25.12 下会丢失,故障时状态会显示 DOWN(到「配置」页可一键修复)。'),
				E('div', { style: 'display:flex;justify-content:space-between;align-items:center;margin-bottom:8px' }, [
					E('span', { 'class': 'cbi-section-descr', style: 'margin:0' }, 'host/none 无独立 bridge 设备,显示为 —'),
					E('button', {
						'class': 'btn cbi-button cbi-button-action',
						style: 'padding:2px 12px',
						click: function() { self.refresh(); }
					}, '刷新')
				]),
				E('table', { 'class': 'table', style: 'width:100%' }, [
					E('thead', {}, E('tr', { 'class': 'tr table-titles' }, [
						E('th', { 'class': 'th', style: 'width:24%' }, '网络'),
						E('th', { 'class': 'th', style: 'width:17%' }, 'bridge'),
						E('th', { 'class': 'th', style: 'width:12%' }, '状态'),
						E('th', { 'class': 'th', style: 'width:17%' }, 'IPv4'),
						E('th', { 'class': 'th', style: 'width:14%' }, '子网'),
						E('th', { 'class': 'th', style: 'width:16%' }, '容器')
					])),
					tbody
				])
			])
		]);
	}
});
