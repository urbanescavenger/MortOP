'use strict';
'require view';
'require rpc';
'require ui';

// shared compact table styling (passwall-style density)
var COMPACT_CSS = '.mortdocker .cbi-section { overflow-x:auto; -webkit-overflow-scrolling:touch; }'
	+ '.mortdocker table.table { width:100%; min-width:640px; table-layout:auto; }'
	+ '.mortdocker table.table td, .mortdocker table.table th {'
	+ '  padding:3px 8px !important; font-size:12px !important; vertical-align:middle;'
	+ '  white-space:nowrap;'
	+ '}'
	+ '.mortdocker .cbi-button { padding:1px 8px !important; font-size:11px !important; line-height:1.6 !important; }'
	+ '.mortdocker h2 { margin:0.5em 0 0.6em; font-size:18px; }'
	+ '.mortdocker h3 { margin:0.2em 0; font-size:15px; }'
	+ '.mortdocker table.info-table td, .mortdocker table.info-table th {'
	+ '  padding:10px 18px !important; font-size:14px !important; line-height:1.8; white-space:normal;'
	+ '}'
	+ '.mortdocker table.info-table td:first-child { width:36%; font-weight:500; }'
	+ '.mortdocker table.info-table tr:nth-child(even) td { background: rgba(128,128,128,.06); }'
	+ '.mortdocker table.info-table th { font-size:14px !important; text-align:center; }'
	+ '@media (max-width: 700px) {'
	+ '  .mortdocker table.table td, .mortdocker table.table th { padding:3px 6px !important; font-size:11px !important; }'
	+ '  .mortdocker table.table { min-width:560px; }'
	+ '  .mortdocker h2 { font-size:16px; }'
	+ '}';

var callList     = rpc.declare({ object: 'mortdocker', method: 'list',            expect: {} });
var callImages   = rpc.declare({ object: 'mortdocker', method: 'images',          expect: {} });
var callNetworks = rpc.declare({ object: 'mortdocker', method: 'networks_health', expect: {} });
var callVolumes  = rpc.declare({ object: 'mortdocker', method: 'volumes',         expect: {} });
var callStatus   = rpc.declare({ object: 'mortdocker', method: 'status',          expect: {} });
var callDockerd  = rpc.declare({ object: 'mortdocker', method: 'dockerd_action',  params: [ 'action' ], expect: {} });

function notify(msg, level) {
	ui.addNotification(null, E('p', {}, msg), level || 'info');
}

function fmtGi(bytes) {
	if (!bytes) return '—';
	return (bytes / 1073741824).toFixed(2) + ' Gi';
}

var ICONS = {
	container: '<svg viewBox="0 0 24 24" width="52" height="52" fill="none" stroke="#3b6fd6" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/><line x1="12" y1="22.08" x2="12" y2="12"/></svg>',
	image: '<svg viewBox="0 0 24 24" width="52" height="52" fill="none" stroke="#3b6fd6" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 12 12 17 22 12"/><polyline points="2 17 12 22 22 17"/></svg>',
	network: '<svg viewBox="0 0 24 24" width="52" height="52" fill="none" stroke="#3b6fd6" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="5" cy="12" r="2.4"/><circle cx="12" cy="5" r="2.4"/><circle cx="12" cy="19" r="2.4"/><circle cx="19" cy="12" r="2.4"/><line x1="7.1" y1="10.9" x2="9.9" y2="6.9"/><line x1="14.1" y1="6.9" x2="16.9" y2="10.9"/><line x1="7.1" y1="13.1" x2="9.9" y2="17.1"/><line x1="14.1" y1="17.1" x2="16.9" y2="13.1"/></svg>',
	volume: '<svg viewBox="0 0 24 24" width="52" height="52" fill="none" stroke="#3b6fd6" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M21 12c0 1.66-4 3-9 3s-9-1.34-9-3"/><path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5"/></svg>'
};

function rawIcon(svg) {
	var tmp = document.createElement('span');
	tmp.innerHTML = svg;
	return tmp.firstChild;
}

function statCard(iconKey, title, total, used, usedLabel) {
	var blue = 'color:#3b6fd6', green = 'color:#2e9e5b';
	return E('div', {
		style: 'flex:1;min-width:160px;display:flex;align-items:center;gap:14px;padding:16px 18px;border:1px solid rgba(128,128,128,.25);border-radius:10px;background:var(--background-color-high, rgba(128,128,128,.06))'
	}, [
		rawIcon(ICONS[iconKey]),
		E('div', {}, [
			E('div', { style: 'font-weight:700;font-size:16px;margin-bottom:2px' }, title),
			E('div', { style: 'font-size:13px;opacity:.9' }, [
				'总计: ', E('span', { style: blue + ';font-weight:700' }, String(total))
			]),
			E('div', { style: 'font-size:13px;opacity:.9' }, [
				(usedLabel || '使用中: '), E('span', { style: green + ';font-weight:700' }, String(used))
			])
		])
	]);
}

function infoRow(label, value) {
	return E('tr', { 'class': 'tr' }, [
		E('td', { 'class': 'td', style: 'width:36%;font-weight:600;opacity:.85' }, label),
		E('td', { 'class': 'td' }, [ E('span', { style: 'font-family:monospace;font-size:12px' }, value) ])
	]);
}

return view.extend({

	runDockerdAction: function(action) {
		var label = action === 'restart' ? '重启' : '停止';
		var warn = action === 'restart'
			? 'dockerd 会短暂停止再自动恢复。期间所有容器会停止,并在 dockerd 起来后按 restart 策略拉起。'
			: 'dockerd 停止后所有容器都会停止,直到你手动启动 dockerd 为止。确定停止?';
		ui.showModal(label + ' dockerd', [
			E('p', {}, warn),
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'btn', click: ui.hideModal }, '取消'),
				E('button', {
					'class': 'btn cbi-button ' + (action === 'restart' ? 'cbi-button-apply' : 'cbi-button-negative'),
					style: 'margin-left:8px',
					click: function() {
						ui.hideModal();
						notify('正在' + label + ' dockerd …', 'info');
						callDockerd(action).then(function(res) {
							res = res || {};
							if (res.ok)
								notify(label + '完成', 'info');
							else
								notify(label + '失败: ' + (res.output || res.error || ''), 'danger');
							setTimeout(function() { window.location.reload(); }, 1500);
						}).catch(function(e) { notify(String(e), 'danger'); });
					}
				}, '确认')
			])
		]);
	},

	render: function() {
		var self = this;

		var cards = E('div', { style: 'display:flex;gap:12px;flex-wrap:wrap;margin:6px 0 16px' }, [
			statCard('container', '容器', '…', '…', '运行中: '),
			statCard('image', '镜像', '…', '…'),
			statCard('network', '网络', '…', '…'),
			statCard('volume', '卷标', '…', '…')
		]);

		var infoTable = E('table', { 'class': 'table info-table', id: 'mortdocker-info' }, [
			E('tbody', {}, [
				E('tr', { 'class': 'tr table-titles' }, [ E('th', { 'class': 'th', colspan: 2 }, '信息') ])
			])
		]);

		function renderInfo(s) {
			var srv = s.server || {};
			var rows = [
				[ 'Docker 版本', srv.Version || s.version || '—' ],
				[ 'Api 版本', srv.ApiVersion || '—' ],
				[ 'MinAPI 版本', srv.MinAPIVersion || '—' ],
				[ 'CPUs', s.cpus ? String(s.cpus) : '—' ],
				[ '总内存', fmtGi(s.mem_total) ],
				[ 'Docker 根目录', (s.root_dir || s.data_root || '—') + (s.root_free ? ' (' + fmtGi(s.root_free) + ' 可用)' : '') ],
				[ '索引服务器地址', s.registry || 'https://index.docker.io/v1/' ],
				[ 'Registry 镜像', (s.mirrors && s.mirrors.length) ? s.mirrors.join(', ') : '未配置' ]
			];
			var tbody = infoTable.querySelector('tbody');
			while (tbody.rows.length > 1) tbody.deleteRow(1);
			rows.forEach(function(r) { tbody.appendChild(infoRow(r[0], r[1])); });
		}

		Promise.all([
			callList().catch(function() { return null; }),
			callImages().catch(function() { return null; }),
			callNetworks().catch(function() { return null; }),
			callVolumes().catch(function() { return null; }),
			callStatus().catch(function() { return null; })
		]).then(function(res) {
			var cList = res[0] && res[0].containers,
			    imgs = res[1] && res[1].images,
			    nets = res[2] && res[2].networks,
			    vols = res[3] && res[3].volumes,
			    st = res[4] || {};

			var running = 0;
			if (cList) cList.forEach(function(c) { if (c.state === 'running') running++; });
			var imgTotal = 0, imgUsed = 0;
			if (imgs) { imgTotal = imgs.length; imgs.forEach(function(i) { if (i.in_use) imgUsed++; }); }
			var netTotal = 0, netUsed = 0;
			if (nets) { netTotal = nets.length; nets.forEach(function(n) { if (n.containers > 0) netUsed++; }); }
			var volTotal = 0, volUsed = 0;
			if (vols) { volTotal = vols.length; vols.forEach(function(v) { if (v.in_use) volUsed++; }); }

			cards.replaceChildren(
				statCard('container', '容器', cList ? cList.length : '?', running, '运行中: '),
				statCard('image', '镜像', imgTotal, imgUsed),
				statCard('network', '网络', netTotal, netUsed),
				statCard('volume', '卷标', volTotal, volUsed)
			);
			renderInfo(st);
		});

		return E('div', { 'class': 'mortdocker cbi-map' }, [
			E('style', {}, COMPACT_CSS),
			E('h2', {}, '概览'),
			E('div', { style: 'margin:0 0 10px' }, [
				E('button', {
					'class': 'btn cbi-button cbi-button-action',
					style: 'margin-right:8px',
					click: function() { self.runDockerdAction('restart'); }
				}, '重启'),
				E('button', {
					'class': 'btn cbi-button cbi-button-negative',
					click: function() { self.runDockerdAction('stop'); }
				}, '停止')
			]),
			cards,
			E('div', { 'class': 'cbi-section' }, [ infoTable ])
		]);
	}
});
