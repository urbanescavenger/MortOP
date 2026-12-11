'use strict';
'require view';
'require rpc';
'require ui';

var callExport    = rpc.declare({ object: 'dockermort', method: 'export',        params: [ 'name' ],              expect: {} });
var callLogs      = rpc.declare({ object: 'dockermort', method: 'logs',          params: [ 'name', 'tail' ],      expect: {} });
var callAction    = rpc.declare({ object: 'dockermort', method: 'action',        params: [ 'name', 'action' ],    expect: {} });
var callUpdate    = rpc.declare({ object: 'dockermort', method: 'update',        params: [ 'name' ],              expect: {} });
var callUpdStatus = rpc.declare({ object: 'dockermort', method: 'update_status', params: [ 'job' ],               expect: {} });
var callUpdAbort  = rpc.declare({ object: 'dockermort', method: 'update_abort',  params: [ 'job' ],               expect: {} });
var callConsole   = rpc.declare({ object: 'dockermort', method: 'console_start', params: [ 'name', 'cmd', 'port', 'uid', 'tls' ], expect: {} });

function notify(msg, level) {
	ui.addNotification(null, E('p', {}, msg), level || 'info');
}

function containerNameFromUrl() {
	var m = window.location.pathname.match(/container\/([^/?#]+)/);
	return m ? decodeURIComponent(m[1]) : null;
}

function kvRow(label, valueNode) {
	valueNode = valueNode == null ? '—' : valueNode;
	var v = (typeof valueNode === 'string' || typeof valueNode === 'number')
		? E('span', { 'class': 'dm-mono', style: 'word-break:break-all;text-align:right' }, String(valueNode))
		: E('span', { style: 'text-align:right' }, [ valueNode ]);
	return E('div', { 'class': 'dm-kv' }, [ E('span', { 'class': 'k' }, label), E('span', { 'class': 'v' }, [ v ]) ]);
}

function fmtTime(iso) {
	if (!iso) return '—';
	return String(iso).replace('T', ' ').replace(/\.\d+Z?$/, ' UTC').replace('Z', ' UTC');
}

return view.extend({

	// 自研页面没有 CBI 表单，隐藏 LuCI 通用的「保存/应用/重置」底栏
	addFooter: function() { return E([]); },

	name: null,

	load: function() {
		this.name = containerNameFromUrl();
		return this.name ? callExport(this.name) : Promise.resolve({ error: '缺少容器名' });
	},

	render: function(res) {
		var self = this;
		res = res || {};

		var name = this.name || '?';
		var backLink = E('a', { 'class': 'dm-link', style: 'font-size:12px', href: L.url('admin/services/dockermort/containers') }, '← 返回容器列表');

		var inf = null;
		try { inf = JSON.parse(res.inspect)[0]; } catch (e) {}
		var st = (inf && inf.State) || {};
		var running = !!st.Running;
		var startedAt = fmtTime(st.StartedAt);
		var composeProject = ((inf && inf.Config && inf.Config.Labels) || {})['com.docker.compose.project'] || '';
		this.composeProject = composeProject;

		// ---- header actions
		var actionRow = E('div', { 'class': 'dm-btn-row', style: 'display:flex;gap:8px;flex-wrap:wrap' }, [
			E('button', { 'class': 'dm-btn dm-btn-danger', click: function() { self.doAction('stop'); }, style: running ? '' : 'display:none' }, '停止'),
			E('button', { 'class': 'dm-btn', click: function() { self.doAction('start'); }, style: running ? 'display:none' : '' }, '启动'),
			E('button', { 'class': 'dm-btn', click: function() { self.doAction('restart'); } }, '重启'),
			E('button', { 'class': 'dm-btn dm-btn-pri', click: function() { self.doUpdate(); } }, '升级'),
			E('button', { 'class': 'dm-btn', click: function() { self.doExport(); } }, '导出'),
			E('button', { 'class': 'dm-btn dm-btn-danger', click: function() { self.doRemove(); } }, '删除')
		]);

		var statePill = E('span', { 'class': 'dm-pill ' + (running ? 'dm-pill-ok' : 'dm-pill-off') }, [ E('i'), running ? '运行中' : (st.Status || '已停止') ]);

		var header = E('div', { style: 'display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;margin:6px 0 12px' }, [
			E('div', {}, [
				E('div', { style: 'display:flex;align-items:center;gap:10px;flex-wrap:wrap' }, [
					E('h2', { style: 'margin:0;font-size:21px' }, name),
					statePill,
					composeProject ? E('span', { 'class': 'dm-chip' }, '⚓ ' + composeProject) : E('span')
				]),
				E('div', { 'class': 'dm-sub', style: 'margin-top:4px' }, ((inf && inf.Id) ? String(inf.Id).slice(0, 12) : '—') +
					' · ' + ((inf && inf.Config && inf.Config.Image) || '') + (startedAt && startedAt !== '—' ? ' · 自 ' + startedAt : ''))
			]),
			actionRow
		]);

		// ---- tabs
		var tabDefs = [
			{ id: 'overview', label: '概览' },
			{ id: 'logs',     label: '日志' },
			{ id: 'console',  label: '控制台' },
			{ id: 'inspect',  label: 'Inspect' }
		];
		var tabBar = E('div', { 'class': 'dm-tabs' }, tabDefs.map(function(t, i) {
			return E('button', {
				'class': 'dm-tab' + (i === 0 ? ' on' : ''),
				'data-tab': t.id
			}, t.label);
		}));

		// ---- 概览 pane: 基本信息（左） + 挂载/环境（右）
		var infoBody = E('div', { 'class': 'dm-panel' }, [
			E('div', { 'class': 'dm-panel-h' }, [ E('span', { 'class': 't' }, '基本信息') ]),
			E('div', { 'class': 'dm-panel-b', id: 'dm-info-body' }, [ E('div', { 'class': 'dm-dim', style: 'padding:8px 0' }, '读取中…') ])
		]);
		var mountsBody = E('div', { 'class': 'dm-panel' }, [
			E('div', { 'class': 'dm-panel-h' }, [ E('span', { 'class': 't' }, [ '挂载 · ', E('small', { id: 'dm-mount-count' }, '') ]) ]),
			E('div', { 'class': 'dm-panel-b', id: 'dm-mounts' }, [ E('div', { 'class': 'dm-dim' }, '读取中…') ])
		]);

		// ---- 日志 pane
		var tailSel = E('select', { 'class': 'dm-inp', style: 'width:80px' }, [
			E('option', { value: '100' }, '100 行'),
			E('option', { value: '200', selected: 'selected' }, '200 行'),
			E('option', { value: '500' }, '500 行'),
			E('option', { value: '1000' }, '1000 行')
		]);
		var logPre = E('pre', {
			style: 'white-space:pre-wrap;word-break:break-all;max-height:52vh;overflow:auto;background:#0d1420;color:#c9d6e4;padding:12px;border-radius:10px;font-size:11px;line-height:1.6'
		}, [ '加载中…' ]);
		function reloadLogs() {
			callLogs(name, tailSel.value).then(function(r) {
				r = r || {};
				logPre.textContent = r.output || r.error || '(空)';
				logPre.scrollTop = logPre.scrollHeight;
			}).catch(function(e) { logPre.textContent = String(e); });
		}
		tailSel.addEventListener('change', reloadLogs);
		var logsPane = E('div', { id: 'md-tab-logs' }, [
			E('div', { style: 'display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:8px;flex-wrap:wrap' }, [
				E('span', { 'class': 'dm-dim', style: 'font-size:11px' }, 'docker logs --tail N --timestamps ' + name),
				E('span', { style: 'display:flex;gap:8px' }, [
					tailSel,
					E('button', { 'class': 'dm-btn', click: reloadLogs }, '刷新'),
					E('button', { 'class': 'dm-btn', click: function() {
						var blob = new Blob([ logPre.textContent ], { type: 'text/plain' });
						var a = document.createElement('a');
						a.href = URL.createObjectURL(blob);
						a.download = name + '.log';
						a.click();
						URL.revokeObjectURL(a.href);
					} }, '下载 .log')
				])
			]),
			logPre
		]);

		// ---- 控制台 pane
		var consolePane = E('div', { id: 'md-tab-console', style: 'display:none' }, [
			E('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:8px' }, [
				E('input', { id: 'md-con-cmd', 'class': 'dm-inp', list: 'md-con-cmds', value: '/bin/sh', style: 'width:160px' }),
				E('datalist', { id: 'md-con-cmds' }, [
					E('option', { value: '/bin/sh' }),
					E('option', { value: '/bin/ash' }),
					E('option', { value: '/bin/bash' }),
					E('option', { value: '/bin/zsh' })
				]),
				E('input', { id: 'md-con-uid', 'class': 'dm-inp', value: '', style: 'width:100px', placeholder: 'uid(可选)' }),
				E('input', { id: 'md-con-port', 'class': 'dm-inp', type: 'number', value: '7682', style: 'width:90px' }),
				E('button', { 'class': 'dm-btn dm-btn-pri', click: function() { self.connectConsole(); } }, '连接')
			]),
			E('p', { 'class': 'dm-dim', style: 'font-size:11px;margin:4px 0 0' },
				'docker exec -it <容器> <cmd>。ttyd 随连接启动，断开自动退出（--once）；uid 留空用 root。'),
			E('iframe', { id: 'md-con-frame', style: 'display:none;width:100%;height:480px;border:1px solid var(--dm-line);border-radius:10px;margin-top:10px;background:#0d1420' })
		]);

		// ---- Inspect pane
		var inspectPane = E('div', { id: 'md-tab-inspect', style: 'display:none' }, [
			E('div', { style: 'display:flex;justify-content:flex-end;margin-bottom:8px' }, [
				E('button', { 'class': 'dm-btn', click: function() {
					var text = res.inspect || '';
					if (navigator.clipboard) navigator.clipboard.writeText(text);
					notify('已复制 inspect JSON', 'info');
				} }, '复制 JSON')
			]),
			E('pre', {
				style: 'white-space:pre;overflow:auto;max-height:60vh;background:#0d1420;color:#c9d6e4;padding:12px;border-radius:10px;font-size:10.5px;line-height:1.6'
			}, [ res.inspect ? prettyJson(res.inspect) : ('无 inspect 数据: ' + (res.error || '')) ])
		]);

		var overviewPane = E('div', { id: 'md-tab-overview' }, [
			E('div', { 'class': 'dm-cols' }, [ infoBody, mountsBody ])
		]);

		var view = E('div', { 'class': 'dockermort' }, [
			E('link', { 'rel': 'stylesheet', 'href': L.resource('dockermort/dockermort.css') + '?v=20261204d' }),
			backLink,
			header,
			tabBar,
			overviewPane,
			logsPane,
			consolePane,
			inspectPane
		]);

		// wire tabs
		var tabEls = view.querySelectorAll('.dm-tab');
		var panes = { overview: overviewPane, logs: logsPane, console: consolePane, inspect: inspectPane };
		Object.keys(panes).forEach(function(k) { panes[k].style.display = 'none'; });
		overviewPane.style.display = '';
		Array.prototype.forEach.call(tabEls, function(b) {
			b.addEventListener('click', function() {
				var id = b.getAttribute('data-tab');
				Array.prototype.forEach.call(tabEls, function(x) { x.classList.toggle('on', x === b); });
				Object.keys(panes).forEach(function(k) { panes[k].style.display = (k === id ? '' : 'none'); });
			});
		});

		// fill overview：注意传的是卡片内部的 body，不是卡片本身，
		// 否则 fillInfo 清空子节点时会把卡片头和 body 内边距一起删掉
		this.fillInfo(infoBody.querySelector('#dm-info-body'), inf, res);
		this.fillMounts(mountsBody.querySelector('#dm-mounts'), inf);
		reloadLogs();

		return view;
	},

	fillInfo: function(panelBody, inf, res) {
		while (panelBody.firstChild) panelBody.removeChild(panelBody.firstChild);
		if (!inf) {
			panelBody.appendChild(E('div', { 'class': 'dm-dim' }, res.error || 'inspect 解析失败'));
			return;
		}
		var cfg = inf.Config || {};
		var host = inf.HostConfig || {};
		var st = inf.State || {};
		var ns = inf.NetworkSettings || {};
		var nets = ns.Networks ? Object.keys(ns.Networks) : [];
		var netDesc = (host.NetworkMode || 'bridge');
		if (nets.length) {
			netDesc += ' · ' + nets.map(function(k) {
					var n = ns.Networks[k];
					return k + (n.IPAddress ? '(' + n.IPAddress + ')' : '');
				}).join(', ');
		}
		var cmd = [].concat(cfg.Entrypoint || [], cfg.Cmd || []).join(' ') || '—';
		var state = st.Status || '—';
		if (st.Running && st.StartedAt) state += ' · 自 ' + fmtTime(st.StartedAt);

		var rows = [
			[ '镜像', E('span', { 'class': 'dm-mono' }, cfg.Image || '—') ],
			[ '镜像 ID', shortId(inf.Image) ],
			[ '状态', state ],
			[ '重启策略', (host.RestartPolicy && host.RestartPolicy.Name) || '—' ],
			[ '重启次数', String(inf.RestartCount != null ? inf.RestartCount : '—') ],
			[ '网络', netDesc ],
			[ '命令', E('code', { 'class': 'dm-mono', style: 'font-size:10px;word-break:break-all' }, cmd) ]
		];

		// ports
		var ports = [];
		var pb = (host.PortBindings) || {};
		for (var cp in pb) {
			var binds = pb[cp] || [];
			for (var i = 0; i < binds.length; i++) {
				var b = binds[i];
				ports.push((b.HostIp && b.HostIp !== '0.0.0.0' ? b.HostIp + ':' : '') + (b.HostPort || '') + '→' + cp);
			}
		}
		if (ports.length) {
			let wrap = E('span', {});
			ports.forEach(function(p) {
				wrap.appendChild(E('span', { 'class': 'dm-chip', style: 'margin-right:4px' }, p));
			});
			rows.push([ '端口', wrap ]);
		}

		rows.forEach(function(kv) { panelBody.appendChild(kvRow(kv[0], kv[1])); });
	},

	fillMounts: function(panelBody, inf) {
		while (panelBody.firstChild) panelBody.removeChild(panelBody.firstChild);
		var mounts = (inf && inf.Mounts) || [];
		var countEl = document.getElementById('dm-mount-count');
		if (countEl) countEl.textContent = String(mounts.length);
		if (!mounts.length) {
			panelBody.appendChild(E('div', { 'class': 'dm-dim' }, '无挂载'));
			return;
		}
		mounts.forEach(function(m) {
			panelBody.appendChild(E('div', {
				style: 'display:flex;gap:8px;align-items:baseline;padding:6px 0;border-bottom:1px solid var(--dm-line);font-size:10.5px;flex-wrap:wrap'
			}, [
				E('span', {
					'class': 'dm-chip',
					style: 'flex:0 0 auto;' + ((m.Type === 'volume') ? 'background:#f3edfb;color:#6d3bd1;border-color:#ddd0f5' : '')
				}, m.Type === 'volume' ? '卷' : '绑定'),
				E('span', { 'class': 'dm-mono', style: 'word-break:break-all' }, (m.Source || '') + ' → ' + (m.Destination || '')),
				m.RW === false ? E('span', { 'class': 'dm-dim', style: 'flex:0 0 auto' }, 'ro') : E('span')
			]));
		});
		// env summary
		var envs = (inf && inf.Config && inf.Config.Env) || [];
		panelBody.appendChild(E('div', { 'class': 'dm-kv', style: 'margin-top:8px' }, [
			E('span', { 'class': 'k' }, '环境变量'),
			E('span', { 'class': 'v' }, envs.length ? envs.length + ' 个（敏感项不展示）' : '—')
		]));
		var hc = inf && inf.State && inf.State.Health ? inf.State.Health.Status : '';
		if (hc)
			panelBody.appendChild(E('div', { 'class': 'dm-kv' }, [
				E('span', { 'class': 'k' }, '健康检查'),
				E('span', { 'class': 'v', style: 'color:' + (hc === 'healthy' ? 'var(--dm-ok)' : 'var(--dm-warn)') }, hc)
			]));
	},

	connectConsole: function() {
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
			notify('已连接，ttyd 端口 ' + res.port, 'info');
		}).catch(function(e) { notify(String(e), 'danger'); });
	},

	doAction: function(action) {
		var self = this;
		var verb = { start: '启动', stop: '停止', restart: '重启' }[action];
		callAction(this.name, action).then(function(res) {
			res = res || {};
			notify(res.rc === 0 ? (verb + '成功') : (verb + '失败: ' + (res.output || '')), res.rc === 0 ? 'info' : 'danger');
			if (res.rc === 0) window.location.reload();
		});
	},

	doUpdate: function() {
		var self = this;
		var name = this.name;

		function showResult(res) {
			res = res || {};
			var text = '';
			if (res.error) text += '错误: ' + res.error + '\n\n';
			if (res.output) text += res.output + '\n';
			if (res.note) text += '\n' + res.note;
			if (!text) text = '（空响应: ' + JSON.stringify(res) + '）';
			if (res.ok === false || res.state === 'fail') text = '【升级失败】\n' + text;
			else if (res.note) notify('升级完成', 'info');
			ui.showModal('升级结果 — ' + name, [
				E('pre', {
					style: 'white-space:pre-wrap;max-height:60vh;overflow:auto;background:#111;color:#d4d4d4;padding:12px;border-radius:4px;font-size:11px'
				}, [ text || '(无输出)' ]),
				E('div', { 'class': 'right' }, [
					E('button', { 'class': 'btn cbi-button cbi-button-action', click: function() { ui.hideModal(); window.location.reload(); } }, '关闭并刷新')
				])
			]);
		}

		// 升级在后台任务里跑，这里轮询状态；大镜像 pull 可能几分钟
		function watch(job) {
			var t0 = Date.now();
			var body = E('pre', {
				style: 'white-space:pre-wrap;max-height:50vh;overflow:auto;background:#111;color:#d4d4d4;padding:12px;border-radius:4px;font-size:11px'
			}, '任务已启动，正在拉取镜像…');
			ui.showModal('升级中 — ' + name, [
				body,
				E('p', { style: 'opacity:.65;font-size:11px' }, '任务在后台执行，可以关掉此窗口，升级会继续。拉取阶段中断是安全的，容器不会受影响。'),
				E('div', { 'class': 'right' }, [
					E('button', {
						'class': 'btn cbi-button cbi-button-negative',
						click: function() {
							if (!confirm('确定中断升级？已下载的镜像层会保留，容器保持原状。'))
								return;
							notify('正在中断…', 'info');
							callUpdAbort(job).then(function(r) {
								r = r || {};
								if (r.ok === false) notify(r.output || r.error || '中断失败', 'warning');
							}).catch(function(e) { notify(String(e), 'danger'); });
						}
					}, '中断升级'),
					E('button', { 'class': 'btn', style: 'margin-left:8px', click: ui.hideModal }, '后台运行')
				])
			]);
			var timer = setInterval(function() {
				callUpdStatus(job).then(function(s) {
					s = s || {};
					if (typeof s.state !== 'string') {
						clearInterval(timer);
						ui.hideModal();
						notify('升级状态查询失败: ' + JSON.stringify(s), 'danger');
						return;
					}
					if (!s.error && s.state === 'running') {
						var lines = (s.output || '').replace(/\r/g, '\n').split('\n').filter(function(l) {
							return l !== '' && l.indexOf('==') !== 0;
						});
						// docker 每秒对每层打一行，同一层只留最新一条
						var uniq = [], seen = {};
						for (var i = lines.length - 1; i >= 0 && uniq.length < 8; i--) {
							var key = lines[i].trim().split(/\s+/)[0] || '';
							if (seen[key]) continue;
							seen[key] = 1;
							uniq.unshift(lines[i]);
						}
						var secs = Math.floor((Date.now() - t0) / 1000);
						var el = secs >= 60 ? Math.floor(secs / 60) + 'm' + (secs % 60) + 's' : secs + 's';
						body.textContent = (s.stage_text ? '▶ ' + s.stage_text + '  ·  已用时 ' + el + '\n\n' : '')
							+ (uniq.join('\n') || '运行中…');
						return;
					}
					clearInterval(timer);
					if (!document.body.contains(body)) { /* modal 已关闭 */ }
					else ui.hideModal();
					showResult(s);
				}).catch(function(e) {
					clearInterval(timer);
					ui.hideModal();
					notify(String(e), 'danger');
				});
			}, 2000);
		}

		ui.showModal('升级 — ' + name, [
			E('p', {}, '将先拉取新镜像，成功后才会给原镜像打 rollback-<时间> tag 并重建容器。compose 管理的走 compose pull + up -d（自动替换容器）；否则重建后旧容器保留为 ' + name + '_old。'),
			E('p', { style: 'opacity:.75;font-size:12px' }, '拉取失败或镜像已是最新时不做任何改动，容器不会中断。任务在后台执行，大镜像可能需要几分钟。 UI-20261211a'),
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'btn', click: ui.hideModal }, '取消'),
				E('button', {
					'class': 'btn cbi-button cbi-button-apply',
					style: 'margin-left:8px',
					click: function() {
						ui.hideModal();
						notify('已提交升级任务…', 'info');
						callUpdate(self.name).then(function(res) {
							res = res || {};
							if (res.job) { watch(res.job); return; }
							showResult(res);
						}).catch(function(e) { notify(String(e), 'danger'); });
					}
				}, '确认升级')
			])
		]);
	},

	doRemove: function() {
		var self = this;
		var name = this.name;
		var body = [
			E('p', {}, '将对该容器执行 docker rm -f（运行中会先强制停止），容器及其可写层、网络配置会被立即删除，不可恢复。绑定的宿主机目录/卷数据不受影响。')
		];
		if (this.composeProject)
			body.push(E('p', { style: 'color:#b45309' }, '该容器由 compose 项目「' + this.composeProject + '」管理：这里只删除容器本身，不会删除 compose 文件；下次对该项目执行 up 会重新创建它。'));
		if (/_old$/.test(name))
			body.push(E('p', { style: 'opacity:.8;font-size:12px' }, '这是升级留下的 _old 旧容器，其对应的 rollback-* 回滚镜像 tag（若有）也会一并删除。'));
		body.push(E('div', { 'class': 'right' }, [
			E('button', { 'class': 'btn', click: ui.hideModal }, '取消'),
			E('button', {
				'class': 'btn cbi-button cbi-button-negative',
				style: 'margin-left:8px',
				click: function() {
					ui.hideModal();
					notify('正在删除 ' + name + '…', 'info');
					callAction(name, 'remove').then(function(res) {
						res = res || {};
						if (res.ok === false || res.rc !== 0) {
							notify('删除失败: ' + (res.output || res.error || '未知错误'), 'danger');
							return;
						}
						var extra = (res.removed_tags && res.removed_tags.length)
							? '（清理回滚 tag: ' + res.removed_tags.map(function(t) { return t.tag; }).join(', ') + '）'
							: '';
						// 页面随即跳回列表，通知会随页面卸载消失，
						// 用 sessionStorage 把提示带到列表页再显示
						try { sessionStorage.setItem('dm-flash', '已删除容器 ' + name + extra); } catch (e) {}
						window.location.href = L.url('admin/services/dockermort/containers');
					}).catch(function(e) { notify('删除失败: ' + e, 'danger'); });
				}
			}, '确认删除')
		]));
		ui.showModal('删除容器 — ' + name, body);
	},

	doExport: function() {
		var self = this;
		callExport(this.name).then(function(res) {
			res = res || {};
			if (res.error) { notify('导出失败: ' + res.error, 'danger'); return; }
			var bundle = {
				exported_at: new Date().toISOString(),
				container: self.name,
				inspect: res.inspect ? JSON.parse(res.inspect) : null,
				compose: res.compose || null
			};
			var blob = new Blob([ JSON.stringify(bundle, null, 2) ], { type: 'application/json' });
			var a = document.createElement('a');
			a.href = URL.createObjectURL(blob);
			a.download = self.name + '.export.json';
			a.click();
			URL.revokeObjectURL(a.href);
			notify('已导出 ' + self.name + '.export.json', 'info');
		}).catch(function(e) { notify(String(e), 'danger'); });
	}
});

function shortId(id) {
	if (!id) return '—';
	var s = String(id).replace(/^sha256:/, '');
	return s.slice(0, 12);
}

function prettyJson(text) {
	try {
		return JSON.stringify(JSON.parse(text), null, 2);
	} catch (e) {
		return text;
	}
}
