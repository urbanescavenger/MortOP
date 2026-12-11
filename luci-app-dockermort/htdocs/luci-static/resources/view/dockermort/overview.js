'use strict';
'require view';
'require rpc';
'require ui';

// B 风 · 25.12 质感版:扁平卡片 + 细描边 + 系统字体,支持 prefers-color-scheme 深色
var CSS = ''
	+ '.dockermort-ov { --dov-ink:#1f2430; --dov-mut:#66707f; --dov-line:#e3e6ea; --dov-panel:#ffffff;'
	+ '  --dov-accent:#3b6fd6; --dov-ok:#2e9e5b; --dov-danger:#c8402e;'
	+ '  --dov-shadow:0 1px 2px rgba(16,24,40,.05); }'
	+ '@media (prefers-color-scheme: dark) {'
	+ '  .dockermort-ov { --dov-ink:#e3e7ee; --dov-mut:#8b96a8; --dov-line:#2b3240; --dov-panel:#1e242e;'
	+ '    --dov-accent:#6ea3ff; --dov-ok:#3ddc84; --dov-danger:#ff6f5b;'
	+ '    --dov-shadow:0 1px 2px rgba(0,0,0,.4); }'
	+ '}'
	+ '.dockermort-ov .do-statusbar{display:flex;align-items:center;gap:12px;background:var(--dov-panel);border:1px solid var(--dov-line);border-radius:12px;box-shadow:var(--dov-shadow);padding:10px 14px;margin:2px 0 14px;flex-wrap:wrap}'
	+ '.dockermort-ov .do-sb-text{flex:1;min-width:180px}'
	+ '.dockermort-ov .do-sb-t1{font-size:13px;font-weight:600;display:flex;align-items:center;gap:8px;color:var(--dov-ink)}'
	+ '.dockermort-ov .do-sb-t2{font-size:11px;color:var(--dov-mut);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;margin-top:2px}'
	+ '.dockermort-ov .do-dot{width:8px;height:8px;border-radius:50%;background:var(--dov-ok);display:inline-block;box-shadow:0 0 0 3px rgba(46,158,91,.18)}'
	+ '.dockermort-ov .do-dot.down{background:var(--dov-danger);box-shadow:0 0 0 3px rgba(200,64,46,.18)}'
	+ '.dockermort-ov .do-btn{font:inherit;font-size:12px;border-radius:8px;padding:6px 14px;cursor:pointer;border:1px solid var(--dov-line);background:var(--dov-panel);color:var(--dov-ink)}'
	+ '.dockermort-ov .do-btn:hover{border-color:var(--dov-accent);color:var(--dov-accent)}'
	+ '.dockermort-ov .do-btn-primary{background:var(--dov-accent);border-color:var(--dov-accent);color:#fff;font-weight:600}'
	+ '.dockermort-ov .do-btn-primary:hover{filter:brightness(1.06);color:#fff}'
	+ '.dockermort-ov .do-btn-danger{color:var(--dov-danger);border-color:var(--dov-danger)}'
	+ '.dockermort-ov .do-btn-danger:hover{background:var(--dov-danger);color:#fff}'
	+ '.dockermort-ov .do-cards{display:flex;gap:12px;flex-wrap:wrap;margin:0 0 14px}'
	+ '.dockermort-ov .do-card{flex:1 1 150px;min-width:150px;display:flex;gap:12px;align-items:center;text-decoration:none;color:inherit;'
	+ '  background:var(--dov-panel);border:1px solid var(--dov-line);border-radius:12px;padding:14px 16px;box-shadow:var(--dov-shadow);'
	+ '  transition:border-color .15s ease, transform .15s ease}'
	+ '.dockermort-ov .do-card:hover{border-color:var(--dov-accent);transform:translateY(-1px)}'
	+ '.dockermort-ov .do-ico{width:44px;height:44px;border-radius:10px;display:flex;align-items:center;justify-content:center;flex:0 0 auto}'
	+ '.dockermort-ov .do-i1{background:#e8eefc;color:#3b6fd6}.dockermort-ov .do-i2{background:#e9f7ee;color:#2e9e5b}'
	+ '.dockermort-ov .do-i3{background:#f2edfb;color:#7c5cd6}.dockermort-ov .do-i4{background:#fdf1e3;color:#c47a12}'
	+ '@media (prefers-color-scheme: dark) {'
	+ '  .dockermort-ov .do-i1{background:rgba(59,111,214,.18);color:#8db1ff}.dockermort-ov .do-i2{background:rgba(46,158,91,.16);color:#5fd68d}'
	+ '  .dockermort-ov .do-i3{background:rgba(124,92,214,.2);color:#b7a3ff}.dockermort-ov .do-i4{background:rgba(196,122,18,.18);color:#eebe6a}'
	+ '}'
	+ '.dockermort-ov .do-k{font-size:11px;color:var(--dov-mut);letter-spacing:.03em}'
	+ '.dockermort-ov .do-v{font-size:23px;font-weight:700;letter-spacing:-.01em;line-height:1.2;font-variant-numeric:tabular-nums;color:var(--dov-ink)}'
	+ '.dockermort-ov .do-v small{font-size:11px;font-weight:500;color:var(--dov-mut)}'
	+ '.dockermort-ov .do-panel{background:var(--dov-panel);border:1px solid var(--dov-line);border-radius:12px;box-shadow:var(--dov-shadow);overflow:hidden}'
	+ '.dockermort-ov .do-panel-h{display:flex;align-items:center;justify-content:space-between;padding:10px 16px;border-bottom:1px solid var(--dov-line);font-size:11px;letter-spacing:.09em;text-transform:uppercase;color:var(--dov-mut)}'
	+ '.dockermort-ov .do-info{width:100%;border-collapse:collapse;font-size:12.5px}'
	+ '.dockermort-ov .do-info td{padding:8px 16px;border-bottom:1px solid var(--dov-line)}'
	+ '.dockermort-ov .do-info tr:last-child td{border-bottom:0}'
	+ '.dockermort-ov .do-info td:first-child{color:var(--dov-mut);width:38%}'
	+ '.dockermort-ov .do-info td:last-child{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px}'
	+ '@media (max-width:700px){ .dockermort-ov .do-cards{flex-direction:column} .dockermort-ov .do-info td:first-child{width:44%} }';

var callList     = rpc.declare({ object: 'dockermort', method: 'list',            expect: {} });
var callImages   = rpc.declare({ object: 'dockermort', method: 'images',          expect: {} });
var callNetworks = rpc.declare({ object: 'dockermort', method: 'networks_health', expect: {} });
var callVolumes  = rpc.declare({ object: 'dockermort', method: 'volumes',         expect: {} });
var callStatus   = rpc.declare({ object: 'dockermort', method: 'status',          expect: {} });
var callDockerd  = rpc.declare({ object: 'dockermort', method: 'dockerd_action',  params: [ 'action' ], expect: {} });

function notify(msg, level) {
	ui.addNotification(null, E('p', {}, msg), level || 'info');
}

function fmtGi(bytes) {
	if (!bytes) return '—';
	return (bytes / 1073741824).toFixed(2) + ' Gi';
}

var ICONS = {
	container: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><path d="M3.3 7l8.7 5 8.7-5M12 22V12"/></svg>',
	image: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M3 9l9-5 9 5-9 5-9-5z"/><path d="M3 14l9 5 9-5"/></svg>',
	network: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="5" cy="12" r="2.2"/><circle cx="12" cy="5" r="2.2"/><circle cx="12" cy="19" r="2.2"/><circle cx="19" cy="12" r="2.2"/><path d="M7 10.9l3.2-3.9M13.8 7l3.2 3.9M7 13.1l3.2 3.9M13.8 17l3.2-3.9"/></svg>',
	volume: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8"><ellipse cx="12" cy="6" rx="7.5" ry="2.5"/><path d="M4.5 6v12c0 1.4 3.4 2.5 7.5 2.5s7.5-1.1 7.5-2.5V6"/><path d="M4.5 12c0 1.4 3.4 2.5 7.5 2.5s7.5-1.1 7.5-2.5"/></svg>'
};

function rawIcon(svg) {
	var tmp = document.createElement('span');
	tmp.innerHTML = svg;
	return tmp.firstChild;
}

function statCard(iconKey, tint, title, main, sub, href) {
	return E('a', { 'class': 'do-card', href: href, title: title }, [
		E('div', { 'class': 'do-ico ' + tint }, [ rawIcon(ICONS[iconKey]) ]),
		E('div', {}, [
			E('div', { 'class': 'do-k' }, title),
			E('div', { 'class': 'do-v' }, [ main, ' ', E('small', {}, sub) ])
		])
	]);
}

function infoRow(label, value) {
	return E('tr', {}, [
		E('td', {}, label),
		E('td', {}, String(value))
	]);
}

return view.extend({

	// 自研页面没有 CBI 表单，隐藏 LuCI 通用的「保存/应用/重置」底栏
	addFooter: function() { return E([]); },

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

		var stateDot = E('span', { 'class': 'do-dot' });
		var stateTitle = E('span', {}, 'dockerd …');
		var stateSub = E('div', { 'class': 'do-sb-t2' }, '读取中…');
		var statusBar = E('div', { 'class': 'do-statusbar' }, [
			E('div', { 'class': 'do-sb-text' }, [
				E('div', { 'class': 'do-sb-t1' }, [ stateDot, stateTitle ]),
				stateSub
			]),
			E('button', {
				'class': 'do-btn do-btn-primary',
				click: function() { self.runDockerdAction('restart'); }
			}, '重启 dockerd'),
			E('button', {
				'class': 'do-btn do-btn-danger',
				click: function() { self.runDockerdAction('stop'); }
			}, '停止')
		]);

		var cards = E('div', { 'class': 'do-cards' }, [
			statCard('container', 'do-i1', '容器', '…', '加载中', L.url('admin/services/dockermort/containers')),
			statCard('image', 'do-i2', '镜像', '…', '加载中', L.url('admin/services/dockermort/images')),
			statCard('network', 'do-i3', '网络', '…', '加载中', L.url('admin/services/dockermort/networks')),
			statCard('volume', 'do-i4', '卷标', '…', '加载中', L.url('admin/services/dockermort/volumes'))
		]);

		var infoBody = E('tbody', {}, [ E('tr', {}, [ E('td', { colspan: 2, style: 'color:var(--dov-mut)' }, '加载中…') ]) ]);
		var infoTable = E('table', { 'class': 'do-info' }, [ infoBody ]);
		var infoPanel = E('div', { 'class': 'do-panel' }, [
			E('div', { 'class': 'do-panel-h' }, [ E('span', {}, '引擎信息') ]),
			infoTable
		]);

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
				statCard('container', 'do-i1', '容器', String(cList ? cList.length : '—'), '运行中 ' + running, L.url('admin/services/dockermort/containers')),
				statCard('image', 'do-i2', '镜像', String(imgTotal || '—'), '使用中 ' + imgUsed, L.url('admin/services/dockermort/images')),
				statCard('network', 'do-i3', '网络', String(netTotal || '—'), '有流量 ' + netUsed, L.url('admin/services/dockermort/networks')),
				statCard('volume', 'do-i4', '卷标', String(volTotal || '—'), '使用中 ' + volUsed, L.url('admin/services/dockermort/volumes'))
			);

			var srv = st.server || {};
			infoBody.replaceChildren(
				infoRow('Docker 版本', (srv.Version || st.version || '—') + (srv.ApiVersion ? ' · API ' + srv.ApiVersion : '')),
				infoRow('CPUs / 总内存', (st.cpus ? st.cpus : '—') + ' · ' + fmtGi(st.mem_total)),
				infoRow('Docker 根目录', (st.root_dir || st.data_root || '—') + (st.root_free ? '(' + fmtGi(st.root_free) + ' 可用)' : '')),
				infoRow('Registry 镜像', (st.mirrors && st.mirrors.length) ? st.mirrors.join(', ') : '未配置(直连)'),
				infoRow('索引服务器', st.registry || 'https://index.docker.io/v1/')
			);

			if (st.running) {
				stateTitle.textContent = 'dockerd 运行中';
				stateDot.classList.remove('down');
			} else {
				stateTitle.textContent = 'dockerd 已停止';
				stateDot.classList.add('down');
			}
			var srv0 = st.server || {};
			stateSub.textContent = 'v' + (srv0.Version || st.version || '?') + (srv0.ApiVersion ? ' · API ' + srv0.ApiVersion : '') + ' · 数据目录 ' + (st.data_root || st.root_dir || '/opt/docker');
		});

		return E('div', { 'class': 'dockermort-ov' }, [
			E('style', {}, CSS),
			statusBar,
			cards,
			infoPanel
		]);
	}
});
