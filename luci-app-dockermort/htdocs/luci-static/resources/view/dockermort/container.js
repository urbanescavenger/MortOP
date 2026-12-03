'use strict';
'require view';
'require rpc';
'require ui';

var COMPACT_CSS = '.dockermort .md-label { font-weight:600; opacity:.85; width:130px; }'
	+ '.dockermort table.table td, .dockermort table.table th { padding:3px 8px !important; font-size:12px !important; }'
	+ '.dockermort .cbi-button { padding:1px 8px !important; font-size:11px !important; line-height:1.6 !important; }'
	+ '.dockermort h2 { margin:0.5em 0 0.6em; font-size:18px; }'
	+ '.dockermort h3 { margin:0.4em 0 0.4em; font-size:15px; }'
	+ '.dockermort .md-back { opacity:.8; text-decoration:none; }'
	+ '.dockermort .md-tabs { display:flex; gap:2px; border-bottom:2px solid rgba(128,128,128,.25); margin:2px 0 10px; }'
	+ '.dockermort .md-tab { padding:6px 18px; cursor:pointer; border:none; background:transparent; color:inherit; opacity:.6; border-bottom:2px solid transparent; margin-bottom:-2px; font-size:13px; border-radius:6px 6px 0 0; }'
	+ '.dockermort .md-tab:hover { opacity:1; background:rgba(128,128,128,.12); }'
	+ '.dockermort .md-tab.active { opacity:1; font-weight:700; border-bottom-color:#3b6fd6; }';

var callExport = rpc.declare({ object: 'dockermort', method: 'export', params: [ 'name' ],           expect: {} });
var callLogs   = rpc.declare({ object: 'dockermort', method: 'logs',   params: [ 'name', 'tail' ],   expect: {} });
var callAction = rpc.declare({ object: 'dockermort', method: 'action', params: [ 'name', 'action' ], expect: {} });
var callUpdate = rpc.declare({ object: 'dockermort', method: 'update', params: [ 'name' ],           expect: {} });
var callConsole = rpc.declare({ object: 'dockermort', method: 'console_start', params: [ 'name', 'cmd', 'port', 'uid', 'tls' ], expect: {} });

function notify(msg, level) {
	ui.addNotification(null, E('p', {}, msg), level || 'info');
}

function containerNameFromUrl() {
	var m = window.location.pathname.match(/container\/([^/?#]+)/);
	return m ? decodeURIComponent(m[1]) : null;
}

function kvRow(k, v) {
	return E('tr', { 'class': 'tr' }, [
		E('td', { 'class': 'td', style: 'width:140px;font-weight:bold;opacity:.85;white-space:normal' }, k),
		E('td', { 'class': 'td', style: 'word-break:break-all;white-space:normal;font-size:12px' }, v)
	]);
}

return view.extend({

	name: null,
	info: null,

	load: function() {
		this.name = containerNameFromUrl();
		return this.name ? callExport(this.name) : Promise.resolve({ error: '缺少容器名' });
	},

	render: function(res) {
		var self = this;
		res = res || {};

		var name = this.name || '?';
		var backLink = E('a', { 'class': 'md-back', href: L.url('admin/services/dockermort/containers') }, '← 返回容器列表');

		function actionBtn(label, cls, fn) {
			return E('button', {
				'class': 'btn cbi-button ' + cls,
				style: 'margin-right:6px',
				click: fn
			}, label);
		}

		var actionRow = E('div', { style: 'margin:2px 0 12px' }, [
			actionBtn('启动', 'cbi-button-positive', function() { self.doAction('start'); }),
			actionBtn('重启', 'cbi-button-action', function() { self.doAction('restart'); }),
			actionBtn('停止', 'cbi-button-negative', function() { self.doAction('stop'); }),
			E('span', { style: 'display:inline-block;width:18px' }),
			actionBtn('升级', 'cbi-button-apply', function() { self.doUpdate(); }),
			actionBtn('导出', 'cbi-button-neutral', function() { self.doExport(); })
		]);

		var switchTab = function(id) {
			var bar = document.getElementById('md-tabs');
			if (bar) bar.querySelectorAll('.md-tab').forEach(function(b) {
				b.classList.toggle('active', b.getAttribute('data-tab') === id);
			});
			['md-tab-overview', 'md-tab-logs', 'md-tab-console'].forEach(function(pid) {
				var p = document.getElementById(pid);
				if (p) p.style.display = (pid === id) ? '' : 'none';
			});
		};

		// ---- overview table
		var infoBody = E('tbody', {}, [
			E('tr', { 'class': 'tr' }, [ E('td', { 'class': 'td', colspan: 2, style: 'opacity:.6' }, '读取中…') ])
		]);

		// ---- logs
		var tailSel = E('select', { 'class': 'cbi-input-select' }, [
			E('option', { value: '100' }, '100 行'),
			E('option', { value: '200', selected: 'selected' }, '200 行'),
			E('option', { value: '500' }, '500 行'),
			E('option', { value: '1000' }, '1000 行')
		]);
		var logPre = E('pre', {
			style: 'white-space:pre-wrap;word-break:break-all;max-height:44vh;overflow:auto;background:#111;color:#d4d4d4;padding:10px;border-radius:4px;font-size:11px;line-height:1.4'
		}, [ '加载中…' ]);

		function reloadLogs() {
			callLogs(name, tailSel.value).then(function(res) {
				res = res || {};
				logPre.textContent = res.output || res.error || '(空)';
				logPre.scrollTop = logPre.scrollHeight;
			}).catch(function(e) { logPre.textContent = String(e); });
		}
		tailSel.addEventListener('change', reloadLogs);

		// parse inspect
		var inf = null;
		try { inf = JSON.parse(res.inspect)[0]; } catch (e) {}

		var view = E('div', { 'class': 'dockermort cbi-map' }, [
			E('style', {}, COMPACT_CSS),
			backLink,
			E('h2', { style: 'margin:0.2em 0 0.1em' }, '容器 — ' + name),
			E('p', { style: 'opacity:.75;margin:0 0 6px' }, '在本页管理该容器:查看概览、日志、控制台,执行启停、升级、导出。'),
			actionRow,

		E('div', { 'class': 'md-tabs', id: 'md-tabs' }, [
			E('button', { 'class': 'md-tab active', 'data-tab': 'md-tab-overview', click: function() { switchTab('md-tab-overview'); } }, '概览'),
			E('button', { 'class': 'md-tab', 'data-tab': 'md-tab-logs', click: function() { switchTab('md-tab-logs'); } }, '日志'),
			E('button', { 'class': 'md-tab', 'data-tab': 'md-tab-console', click: function() { switchTab('md-tab-console'); } }, '控制台')
		]),

		E('div', { id: 'md-tab-overview', 'class': 'md-tabpane' }, [
			E('table', { 'class': 'table', style: 'width:100%' }, [ infoBody ])
		]),

		E('div', { id: 'md-tab-logs', 'class': 'md-tabpane', style: 'display:none' }, [
			E('div', { style: 'display:flex;justify-content:space-between;align-items:center;margin-bottom:6px' }, [
				E('span', { style: 'opacity:.7;font-size:12px' }, 'docker logs --tail N --timestamps'),
				E('span', {}, [
					tailSel,
					E('button', {
						'class': 'btn cbi-button cbi-button-action',
						style: 'margin-left:6px',
						click: reloadLogs
					}, '刷新')
				])
			]),
			logPre
		]),

		E('div', { id: 'md-tab-console', 'class': 'md-tabpane', style: 'display:none' }, [
			E('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;align-items:center' }, [
				E('span', {}, [
					E('input', { id: 'md-con-cmd', 'class': 'cbi-input-text', list: 'md-con-cmds', value: '/bin/sh', style: 'width:170px;font-family:monospace', placeholder: '/bin/sh' }),
					E('datalist', { id: 'md-con-cmds' }, [
						E('option', { value: '/bin/sh' }),
						E('option', { value: '/bin/ash' }),
						E('option', { value: '/bin/bash' }),
						E('option', { value: '/bin/zsh' })
					])
				]),
				E('input', { id: 'md-con-uid', 'class': 'cbi-input-text', value: '', style: 'width:110px', placeholder: 'uid(可选)' }),
				E('input', { id: 'md-con-port', 'class': 'cbi-input-text', type: 'number', value: '7682', style: 'width:90px' }),
				E('button', {
					'class': 'btn cbi-button cbi-button-apply',
					click: function() { self.connectConsole(); }
				}, '连接')
			]),
			E('p', { style: 'opacity:.7;font-size:12px;margin:6px 0 0' },
				'对应 docker exec -it <容器> <cmd>。ttyd 随连接启动,断开后自动退出(--once);uid 留空用 root。'),
			E('iframe', { id: 'md-con-frame', style: 'display:none;width:100%;height:480px;border:1px solid rgba(128,128,128,.4);border-radius:4px;margin-top:8px' })
		])
		]);

		// fill overview
		this.fillInfo(infoBody, inf, res);
		reloadLogs();
		return view;
	},

	fillInfo: function(infoBody, inf, res) {
		while (infoBody.firstChild) infoBody.removeChild(infoBody.firstChild);
		if (!inf) {
			infoBody.appendChild(kvRow('错误', res.error || 'inspect 解析失败'));
			return;
		}
		var cfg = inf.Config || {};
		var host = inf.HostConfig || {};
		var st = inf.State || {};
		var ns = inf.NetworkSettings || {};
		var netNames = ns.Networks ? Object.keys(ns.Networks) : [];
		var netDesc = (host.NetworkMode || 'bridge') + (netNames.length
			? ' · ' + netNames.map(function(k) {
				var n = ns.Networks[k];
				return k + (n.IPAddress ? '(' + n.IPAddress + ')' : '');
			}).join(', ')
			: '');
		var mounts = (inf.Mounts || []).map(function(m) {
			return (m.Type === 'volume' ? '[卷] ' : '[绑定] ') + (m.Source || '') + ' → ' + m.Destination + (m.RW === false ? ' (ro)' : '');
		});
		var cmd = [].concat(cfg.Entrypoint || [], cfg.Cmd || []).join(' ') || '—';
		var started = (st.StartedAt || '').replace('T', ' ').replace(/\..*$/, '');
		var state = st.Status || '—';
		if (st.Running && started) state += ' · 自 ' + started;

		var rows = [
			[ '镜像', cfg.Image || '—' ],
			[ '镜像 ID', (inf.Image || '').replace(/^sha256:/, '').slice(0, 12) ],
			[ '状态', state ],
			[ '重启策略', (host.RestartPolicy && host.RestartPolicy.Name) || '—' ],
			[ '重启次数', String(inf.RestartCount != null ? inf.RestartCount : '—') ],
			[ '网络', netDesc ],
			[ '命令', cmd ],
			[ '挂载(' + mounts.length + ')', mounts.length ? mounts.join('\n') : '无' ]
		];
		rows.forEach(function(kv) { infoBody.appendChild(kvRow(kv[0], kv[1])); });

		// 多行挂载:把最后一格按行拆成 div
		var lastCell = infoBody.lastElementChild && infoBody.lastElementChild.querySelector('td:last-child');
		if (lastCell) {
			var txt = lastCell.textContent || '';
			if (txt.indexOf('\n') >= 0)
				lastCell.innerHTML = txt.split('\n').map(function(l) {
					var d = document.createElement('div');
					d.textContent = l;
					return d.outerHTML;
				}).join('');
		}
	},

	connectConsole: function() {
		var self = this;
		var cmd = (document.getElementById('md-con-cmd').value || '/bin/sh').trim();
		var uid = (document.getElementById('md-con-uid').value || '').trim();
		var port = parseInt(document.getElementById('md-con-port').value, 10) || 7682;
		var tls = window.location.protocol === 'https:';
		callConsole(this.name, cmd, port, uid, tls).then(function(res) {
			res = res || {};
			if (!res.ok) {
				notify('控制台启动失败: ' + (res.error || res.output || ''), 'danger');
				return;
			}
			var f = document.getElementById('md-con-frame');
			f.src = (tls ? 'https://' : 'http://') + window.location.hostname + ':' + res.port + '/';
			f.style.display = 'block';
			notify('已连接,ttyd 端口 ' + res.port, 'info');
		}).catch(function(e) { notify(String(e), 'danger'); });
	},

	doAction: function(action) {
		var verb = { start: '启动', stop: '停止', restart: '重启' }[action];
		callAction(this.name, action).then(function(res) {
			res = res || {};
			notify(res.rc === 0 ? (verb + '成功') : (verb + '失败: ' + (res.output || '')), res.rc === 0 ? 'info' : 'danger');
			if (res.rc === 0) window.location.reload();
		});
	},

	doUpdate: function() {
		var self = this;
		ui.showModal('一键更新 — ' + this.name, [
			E('p', {}, '确定重建容器?compose 管理的走 compose pull + up -d;否则按 inspect 重建。'),
			E('p', { style: 'opacity:.75' }, '执行期间容器会短暂中断。'),
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'btn', click: ui.hideModal }, '取消'),
				E('button', {
					'class': 'btn cbi-button cbi-button-apply',
					style: 'margin-left:8px',
					click: function() {
						ui.hideModal();
						notify('正在更新…', 'info');
						callUpdate(self.name).then(function(res) {
							res = res || {};
							var text = (res.error ? '错误: ' + res.error + '\n\n' : '') + (res.output || '(无输出)');
							if (res.ok === false) text = '【可能失败】\n' + text;
							ui.showModal('更新结果', [
								E('pre', {
									style: 'white-space:pre-wrap;max-height:60vh;overflow:auto;background:#111;color:#d4d4d4;padding:12px;border-radius:4px;font-size:12px'
								}, [ text ]),
								E('div', { 'class': 'right' }, [
									E('button', { 'class': 'btn', click: ui.hideModal }, '关闭')
								])
							]);
							setTimeout(function() { window.location.reload(); }, 1500);
						}).catch(function(e) { notify(String(e), 'danger'); });
					}
				}, '确认')
			])
		]);
	},

	doExport: function() {
		var self = this;
		callExport(this.name).then(function(res) {
			res = res || {};
			if (res.error) { notify('导出失败: ' + res.error, 'danger'); return; }
			var blob = new Blob([ res.inspect ], { type: 'application/json' });
			var a = document.createElement('a');
			a.href = URL.createObjectURL(blob);
			a.download = self.name + '.inspect.json';
			a.click();
			URL.revokeObjectURL(a.href);
		}).catch(function(e) { notify(String(e), 'danger'); });
	}
});
