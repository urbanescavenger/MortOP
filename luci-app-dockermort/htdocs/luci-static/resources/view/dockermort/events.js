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

var callEvents = rpc.declare({ object: 'dockermort', method: 'events', expect: {} });

function notify(msg, level) {
	ui.addNotification(null, E('p', {}, msg), level || 'info');
}

function fmtTime(ts) {
	if (!ts) return '—';
	var d = new Date(ts * 1000);
	function p(n) { return n < 10 ? '0' + n : '' + n; }
	return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' +
		p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
}

return view.extend({

	render: function() {
		var self = this;

		var tbody = E('tbody', {}, [
			E('tr', { 'class': 'tr' }, [ E('td', { 'class': 'td', colspan: 4 }, '加载中…') ])
		]);

		this.refresh = function() {
			callEvents().then(function(res) {
				while (tbody.firstChild) tbody.removeChild(tbody.firstChild);
				if (res && res.error) {
					notify('事件获取失败: ' + res.error, 'danger');
					return;
				}
				var list = (res && res.events) || [];
				if (list.length === 0)
					tbody.appendChild(E('tr', { 'class': 'tr' }, [
						E('td', { 'class': 'td', colspan: 4, style: 'opacity:.6' }, '过去 24 小时没有 docker 事件')
					]));
				list.forEach(function(ev) {
					var typeColor = { container: '#2e9e5b', image: '#2f81d6', network: '#c8a020', volume: '#9b59b6', daemon: '#c0504d' }[ev.type] || '#888';
					tbody.appendChild(E('tr', { 'class': 'tr' }, [
						E('td', { 'class': 'td', style: 'white-space:nowrap;font-size:12px' }, fmtTime(ev.time)),
						E('td', { 'class': 'td' }, [
							E('span', {
								style: 'display:inline-block;padding:1px 8px;border-radius:8px;font-size:11px;color:#fff;background:' + typeColor
							}, ev.type || '?')
						]),
						E('td', { 'class': 'td', style: 'font-size:12px' }, ev.action || ''),
						E('td', { 'class': 'td', style: 'font-size:12px;word-break:break-all' }, ev.actor || '')
					]));
				});
			}).catch(function(e) { notify('事件获取失败: ' + e, 'danger'); });
		};

		this.refresh();

		return E('div', { 'class': 'dockermort cbi-map' }, [ E('style', {}, COMPACT_CSS),
			E('h2', {}, '事件'),
			E('div', { 'class': 'cbi-section' }, [
				E('div', { style: 'display:flex;justify-content:space-between;align-items:center;margin-bottom:8px' }, [
					E('span', { style: 'opacity:.75' }, 'docker daemon 最近 24 小时事件(最多 200 条,新的在前)'),
					E('button', {
						'class': 'btn cbi-button cbi-button-action',
						style: 'padding:2px 12px',
						click: function() { self.refresh(); }
					}, '刷新')
				]),
				E('table', { 'class': 'table', style: 'width:100%' }, [
					E('thead', {}, E('tr', { 'class': 'tr table-titles' }, [
						E('th', { 'class': 'th', style: 'width:18%' }, '时间'),
						E('th', { 'class': 'th', style: 'width:12%' }, '类型'),
						E('th', { 'class': 'th', style: 'width:28%' }, '动作'),
						E('th', { 'class': 'th', style: 'width:42%' }, '对象')
					])),
					tbody
				])
			])
		]);
	}
});
