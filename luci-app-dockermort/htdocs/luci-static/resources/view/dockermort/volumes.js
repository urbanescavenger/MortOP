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

var callVolumes   = rpc.declare({ object: 'dockermort', method: 'volumes',       expect: {} });
var callVolRemove = rpc.declare({ object: 'dockermort', method: 'volume_remove', params: [ 'name', 'force' ], expect: {} });

function notify(msg, level) {
	ui.addNotification(null, E('p', {}, msg), level || 'info');
}

return view.extend({

	render: function() {
		var self = this;

		var tbody = E('tbody', {}, [
			E('tr', { 'class': 'tr' }, [ E('td', { 'class': 'td', colspan: 5 }, '加载中…') ])
		]);
		var summary = E('span', { style: 'opacity:.8' }, '');

		this.refresh = function() {
			callVolumes().then(function(res) {
				while (tbody.firstChild) tbody.removeChild(tbody.firstChild);
				if (res && res.error) {
					notify('卷列表获取失败: ' + res.error, 'danger');
					return;
				}
				var list = (res && res.volumes) || [];
				summary.textContent = list.length + ' 个卷';
				list.forEach(function(v) {
					tbody.appendChild(E('tr', { 'class': 'tr' }, [
						E('td', { 'class': 'td' }, [ E('strong', {}, v.name) ]),
						E('td', { 'class': 'td', style: 'font-size:12px' }, v.driver),
						E('td', { 'class': 'td', style: 'font-size:12px' }, v.scope || ''),
						E('td', { 'class': 'td', style: 'font-size:11px;word-break:break-all;max-width:420px;opacity:.85' }, v.mountpoint),
						E('td', { 'class': 'td' }, [
							E('button', {
								'class': 'btn cbi-button cbi-button-negative',
								style: 'font-size:12px;padding:3px 10px',
								click: function() { self.removeVolume(v); }
							}, '删除')
						])
					]));
				});
			}).catch(function(e) { notify('卷列表获取失败: ' + e, 'danger'); });
		};

		this.removeVolume = function(v) {
			var forceBox = E('input', { type: 'checkbox', id: 'dockermort-vol-force' });
			ui.showModal('删除卷 — ' + v.name, [
				E('p', {}, [ '确定删除卷 ', E('code', {}, v.name), ' ?' ]),
				E('p', { style: 'opacity:.75;font-size:12px' }, '被容器占用的卷会被 docker 拒绝;强制(-f)也删不掉正在使用的卷。'),
				E('label', { style: 'display:block;margin:8px 0' }, [ forceBox, ' 强制删除 (-f)' ]),
				E('div', { 'class': 'right' }, [
					E('button', { 'class': 'btn', click: ui.hideModal }, '取消'),
					E('button', {
						'class': 'btn cbi-button cbi-button-negative',
						style: 'margin-left:8px',
						click: function() {
							var force = document.getElementById('dockermort-vol-force').checked;
							ui.hideModal();
							callVolRemove(v.name, force).then(function(res) {
								res = res || {};
								if (res.ok)
									notify('已删除卷 ' + v.name, 'info');
								else
									notify('删除失败: ' + (res.output || res.error || ''), 'danger');
								self.refresh();
							}).catch(function(e) { notify(String(e), 'danger'); });
						}
					}, '删除')
				])
			]);
		};

		this.refresh();

		return E('div', { 'class': 'dockermort cbi-map' }, [ E('style', {}, COMPACT_CSS),
			E('h2', {}, '卷标'),
			E('div', { 'class': 'cbi-section' }, [
				E('div', { style: 'display:flex;justify-content:space-between;align-items:center' }, [
					summary,
					E('button', {
						'class': 'btn cbi-button cbi-button-action',
						style: 'padding:2px 12px',
						click: function() { self.refresh(); }
					}, '刷新')
				]),
				E('table', { 'class': 'table', style: 'width:100%;margin-top:8px' }, [
					E('thead', {}, E('tr', { 'class': 'tr table-titles' }, [
						E('th', { 'class': 'th', style: 'width:28%' }, '名称'),
						E('th', { 'class': 'th', style: 'width:10%' }, '驱动'),
						E('th', { 'class': 'th', style: 'width:8%' }, 'Scope'),
						E('th', { 'class': 'th', style: 'width:42%' }, '挂载点'),
						E('th', { 'class': 'th', style: 'width:12%' }, '操作')
					])),
					tbody
				])
			])
		]);
	}
});
