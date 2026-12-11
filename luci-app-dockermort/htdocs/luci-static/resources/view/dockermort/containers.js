'use strict';
'require view';
'require rpc';
'require ui';
'require poll';

var callList     = rpc.declare({ object: 'dockermort', method: 'list',         expect: {} });
var callAction   = rpc.declare({ object: 'dockermort', method: 'action',       params: [ 'name', 'action' ], expect: {} });
var callLogs     = rpc.declare({ object: 'dockermort', method: 'logs',         params: [ 'name', 'tail' ],   expect: {} });
var callExec     = rpc.declare({ object: 'dockermort', method: 'exec',         params: [ 'cmd' ],            expect: {} });
var callUpdate   = rpc.declare({ object: 'dockermort', method: 'update',       params: [ 'name' ],           expect: {} });
var callUpdStatus = rpc.declare({ object: 'dockermort', method: 'update_status', params: [ 'job' ],          expect: {} });

// 升级是后台任务，轮询到结束为止（2s 一次）
function waitJob(job, cb) {
	function tick() {
		callUpdStatus(job).then(function(s) {
			s = s || {};
			if (!s.error && s.state === 'running') { setTimeout(tick, 2000); return; }
			cb(s);
		}).catch(function(e) { cb({ ok: false, state: 'fail', output: String(e) }); });
	}
	tick();
}
var callExport   = rpc.declare({ object: 'dockermort', method: 'export',       params: [ 'name' ],           expect: {} });
var callNetworks = rpc.declare({ object: 'dockermort', method: 'networks',     expect: {} });
var callCreate   = rpc.declare({ object: 'dockermort', method: 'create',       params: [ 'spec' ],           expect: {} });
var callImages   = rpc.declare({ object: 'dockermort', method: 'images',       expect: {} });

var ICON = {
	stop:    '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><rect x="6" y="6" width="12" height="12" rx="1.5" fill="currentColor" stroke="none"/></svg>',
	play:    '<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>',
	restart: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M21 12a9 9 0 1 1-2.6-6.4M21 3v6h-6"/></svg>',
	logs:    '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 6h16M4 12h16M4 18h10"/></svg>'
};
function icon(name) {
	var t = document.createElement('span');
	t.innerHTML = ICON[name] || '';
	return t.firstChild;
}

function notify(msg, level) {
	ui.addNotification(null, E('p', {}, msg), level || 'info');
}

function download(filename, text) {
	var blob = new Blob([ text ], { type: 'application/octet-stream' });
	var a = document.createElement('a');
	a.href = URL.createObjectURL(blob);
	a.download = filename;
	document.body.appendChild(a);
	a.click();
	a.remove();
	URL.revokeObjectURL(a.href);
}

function fmtPorts(raw) {
	// "0.0.0.0:8080->80/tcp, :::8080->80/tcp, 9000/tcp" -> [{label, exposed}]
	if (!raw) return [];
	var out = [];
	raw.split(',').forEach(function(part) {
		var p = part.trim();
		if (!p) return;
		var m = p.match(/^(?:\[?[0-9a-fA-F.:]+\]?:)?(\d+(?:-\d+)?)->(\d+(?:-\d+)?)\/(\w+)$/);
		if (m) {
			out.push({ label: m[1] + '→' + m[2] + '/' + m[3], exposed: false });
			return;
		}
		m = p.match(/^(\d+(?:-\d+)?)\/(\w+)$/);
		if (m)
			out.push({ label: m[1] + '/' + m[2], exposed: true });
		else
			out.push({ label: p, exposed: true });
	});
	return out;
}

function parseMemUsed(s) {
	// "412.3MiB / 15.6GiB" -> "412 MiB"
	if (!s) return '';
	var part = ('' + s).split('/')[0].trim();
	var m = part.match(/^([\d.]+)\s*([kKMGTPE]i?B?|B)$/);
	if (!m) return part;
	var n = parseFloat(m[1]);
	var unit = m[2].toUpperCase().replace('IB', 'iB').replace('IB','iB');
	return (n >= 100 ? Math.round(n) : n.toFixed(n < 10 ? 1 : 0)) + ' ' + m[2].replace(/iB?$/i, 'iB');
}

function parseNetIO(s) {
	if (!s) return '';
	var parts = ('' + s).split('/');
	if (parts.length !== 2) return s.trim();
	function short(x) {
		x = x.trim();
		var m = x.match(/^([\d.]+)\s*([kKMGTP]?B)$/);
		if (!m) return x;
		var n = parseFloat(m[1]), u = m[2].toUpperCase();
		if (u === 'B') return x;
		if (n >= 1024) return (n / 1024).toFixed(1) + (u[0] === 'K' ? 'M' : u[0] === 'M' ? 'G' : 'T') + 'B';
		return Math.round(n) + u[0] + 'B';
	}
	return '↓' + short(parts[0]) + ' ↑' + short(parts[1]);
}

function statePill(c) {
	var st = (c.state || '').toLowerCase();
	var label, cls;
	if (st === 'running') {
		var healthy = /\(healthy\)/.test(c.status || '');
		label = healthy ? '健康' : '运行中';
		cls = 'dm-pill dm-pill-ok';
	} else if (st === 'paused') {
		label = '已暂停'; cls = 'dm-pill dm-pill-warn';
	} else if (st === 'restarting') {
		label = '重启中'; cls = 'dm-pill dm-pill-warn';
	} else {
		label = '已停止'; cls = 'dm-pill dm-pill-off';
	}
	return E('span', { 'class': cls }, [ E('i'), label ]);
}

function statsLine(c) {
	if (!c.stats) return null;
	var mem = parseMemUsed(c.stats.mem);
	var net = parseNetIO(c.stats.net);
	var bits = [];
	if (c.stats.cpu) bits.push('CPU ' + c.stats.cpu);
	if (mem) bits.push('MEM ' + mem);
	if (net) bits.push(net);
	return bits.length ? E('div', { 'class': 'dm-sub' }, bits.join(' · ')) : null;
}


// Parse `docker run ...` / `docker create ...` into a spec object.
// Client-side, best-effort; unknown flags are reported, not applied.
function parseDockerRun(line) {
	var spec = { ports: [], volumes: [], env: [], cap_add: [] };
	var unknown = [];

	line = (line || '').replace(/\r?\n/g, ' ').trim();
	var tokens = [], cur = '', q = null;
	for (var i = 0; i < line.length; i++) {
		var ch = line[i];
		if (q) { if (ch === q) q = null; else cur += ch; }
		else if (ch === '"' || ch === "'") q = ch;
		else if (/\s/.test(ch)) { if (cur) { tokens.push(cur); cur = ''; } }
		else cur += ch;
	}
	if (cur) tokens.push(cur);

	var i = 0;
	if (tokens[i] === 'docker') i++;
	if (tokens[i] === 'run' || tokens[i] === 'create') i++;

	var valFlags = { name:1, network:1, net:1, restart:1, hostname:1, h:1, user:1, u:1,
		workdir:1, w:1, entrypoint:1, env:1, e:1, volume:1, v:1, publish:1, p:1, 'cap-add':1, };

	function apply(key, val) {
		switch (key) {
			case 'name': spec.name = val; break;
			case 'network': case 'net': spec.network = val; break;
			case 'restart': spec.restart = val; break;
			case 'hostname': case 'h': spec.hostname = val; break;
			case 'user': case 'u': spec.user = val; break;
			case 'workdir': case 'w': spec.workdir = val; break;
			case 'entrypoint': spec.entrypoint = val; break;
			case 'env': case 'e': spec.env.push(val); break;
			case 'volume': case 'v': spec.volumes.push(val); break;
			case 'publish': case 'p': spec.ports.push(val); break;
			case 'cap-add': spec.cap_add.push(val); break;
			case 'privileged': spec.privileged = true; break;
			case 'detach': case 'rm': case 'interactive': case 'tty':
			case 'publish-all': case 'read-only': case 'tty-':
				break;
			default: unknown.push('--' + key + (val ? '=' + val : ''));
		}
	}

	while (i < tokens.length) {
		var t = tokens[i];
		if (t === '--') { spec.command = tokens.slice(i + 1).join(' '); break; }

		if (t.indexOf('--') === 0) {
			var body = t.slice(2), eq = body.indexOf('='), key, val;
			if (eq >= 0) { key = body.slice(0, eq); val = body.slice(eq + 1); }
			else {
				key = body;
				if (valFlags[key]) { val = tokens[++i]; }
			}
			apply(key, val);
		} else if (t.charAt(0) === '-' && t.length > 1) {
			var s = t.slice(1);
			for (var j = 0; j < s.length; j++) {
				var ch2 = s[j];
				if (ch2 === 'd' || ch2 === 'i' || ch2 === 't' || ch2 === 'P') continue; // 忽略 -d -i -t -P
				var shortMap = { p: 'publish', v: 'volume', e: 'env', h: 'hostname', u: 'user', w: 'workdir' };
				var k2 = shortMap[ch2];
				if (k2) {
					var rest = s.slice(j + 1);
					apply(k2, rest !== '' ? rest : tokens[++i]);
					break;
				}
				unknown.push('-' + s); break;
			}
		} else {
			spec.image = t;
			spec.command = tokens.slice(i + 1).join(' ');
			break;
		}
		i++;
	}
	return { spec: spec, unknown: unknown };
}

return view.extend({

	// 自研页面没有 CBI 表单，隐藏 LuCI 通用的「保存/应用/重置」底栏
	addFooter: function() { return E([]); },

	containers: [],
	filter: '',
	selected: {},

	selCount: function() {
		var n = 0;
		for (var k in this.selected) if (this.selected[k]) n++;
		return n;
	},

	selNames: function() {
		var alive = {};
		this.containers.forEach(function(c) { alive[c.name] = 1; });
		var out = [];
		for (var k in this.selected) if (this.selected[k] && alive[k]) out.push(k);
		return out;
	},

	filtered: function() {
		var f = (this.filter || '').trim().toLowerCase();
		if (!f) return this.containers;
		return this.containers.filter(function(c) {
			var hay = (c.name + ' ' + c.image + ' ' + (c.ports || '') + ' ' + (c.compose || '')).toLowerCase();
			return hay.indexOf(f) >= 0;
		});
	},

	updateBatchBar: function() {
		var bar = document.getElementById('dm-batchbar');
		if (!bar) return;
		var n = this.selCount();
		var counter = document.getElementById('dm-sel-n');
		if (counter) counter.textContent = String(n);
		var disabled = n === 0;
		['dm-batch-del', 'dm-batch-upgrade', 'dm-batch-export'].forEach(function(id) {
			var b = document.getElementById(id);
			if (b) b.disabled = disabled;
		});
	},

	refreshTable: function() {
		var self = this;
		return callList().then(function(res) {
			if (res && res.containers) {
				self.containers = res.containers;
				// drop selection for vanished containers
				var alive = {};
				self.containers.forEach(function(c) { alive[c.name] = 1; });
				Object.keys(self.selected).forEach(function(k) { if (!alive[k]) delete self.selected[k]; });
				self.renderRows();
				self.updateBatchBar();
			} else if (res && res.error) {
				notify('列表获取失败: ' + res.error, 'danger');
			}
		}).catch(function(e) { notify('列表获取失败: ' + e, 'danger'); });
	},

	renderRows: function() {
		var self = this;
		var tbody = document.getElementById('dm-rows');
		if (!tbody) return;
		while (tbody.firstChild) tbody.removeChild(tbody.firstChild);

		var running = 0;
		this.containers.forEach(function(c) { if (c.state === 'running') running++; });
		var summary = document.getElementById('dm-summary');
		if (summary)
			summary.textContent = this.containers.length + ' 个容器 · ' + running + ' 运行中';

		var list = this.filtered();
		if (!list.length) {
			tbody.appendChild(E('tr', {}, [
				E('td', { colspan: 6, 'class': 'dm-dim', style: 'text-align:center;padding:24px' },
					this.filter ? '没有匹配的容器' : '没有容器')
			]));
			return;
		}

		// header select-all checkbox state
		var allBox = document.getElementById('dm-select-all');
		if (allBox) {
			var selInView = list.filter(function(c) { return self.selected[c.name]; }).length;
			allBox.checked = selInView > 0 && selInView === list.length;
		}

		list.forEach(function(c) {
			var isRunning = c.state === 'running';
			var ports = fmtPorts(c.ports);
			var PORT_MAX = 4;
			var shownPorts = ports.slice(0, PORT_MAX);

			var row = E('tr', {}, [
				E('td', {}, [
					E('input', {
						'class': 'dm-chk', type: 'checkbox', 'aria-label': '选择 ' + c.name,
						checked: this.selected[c.name] ? 'checked' : null,
						change: function(ev) {
							if (ev.target.checked) self.selected[c.name] = true; else delete self.selected[c.name];
							self.updateBatchBar();
							self.updateSelectAll();
						}
					})
				]),
				E('td', {}, [
					E('a', {
						'class': 'dm-link', style: 'font-weight:650',
						href: L.url('admin/services/dockermort/container', c.name)
					}, c.name),
					E('div', { 'class': 'dm-sub' }, (c.id || '').slice(0, 12) + ' · ' + (c.image || ''))
				]),
				E('td', {}, [ statePill(c), statsLine(c) ]),
				E('td', { 'class': 'dm-mono dm-dim' }, c.net_ips || c.network || '—'),
				E('td', {}, [
					E('div', { style: 'display:flex;flex-wrap:wrap;gap:3px;max-width:260px' },
						shownPorts.map(function(p) {
							return E('span', { 'class': 'dm-chip' + (p.exposed ? ' dm-chip-dim' : ''), title: c.ports || '' }, p.label);
						}).concat(ports.length > PORT_MAX ? [
							E('span', { 'class': 'dm-chip', title: ports.slice(PORT_MAX).map(function(p){ return p.label; }).join('\n') }, '+' + (ports.length - PORT_MAX) + ' 更多')
						] : []))
				]),
				E('td', { style: 'white-space:nowrap' }, [
					E('button', {
						'class': 'dm-iconbtn', title: isRunning ? '停止' : '启动',
						click: function() { self.togglePower(c); }
					}, icon(isRunning ? 'stop' : 'play')),
					E('button', {
						'class': 'dm-iconbtn', title: '重启',
						click: function() { self.doAction(c.name, 'restart'); }
					}, icon('restart')),
					E('button', {
						'class': 'dm-iconbtn', title: '日志',
						click: function() { self.showLogs(c.name); }
					}, icon('logs'))
				])
			]);
			tbody.appendChild(row);
		}, this);
	},

	updateSelectAll: function() {
		var allBox = document.getElementById('dm-select-all');
		if (!allBox) return;
		var list = this.filtered();
		if (!list.length) { allBox.checked = false; allBox.indeterminate = false; return; }
		var n = list.filter(function(c) { return this.selected[c.name]; }, this).length;
		allBox.checked = n === list.length;
		allBox.indeterminate = n > 0 && n < list.length;
	},

	toggleSelectAll: function(checked) {
		var list = this.filtered();
		var self = this;
		list.forEach(function(c) {
			if (checked) self.selected[c.name] = true; else delete self.selected[c.name];
		});
		this.renderRows();
		this.updateBatchBar();
	},

	togglePower: function(c) {
		var self = this;
		var action = c.state === 'running' ? 'stop' : 'start';
		callAction(c.name, action).then(function(res) {
			res = res || {};
			if (res.ok || res.rc === 0)
				notify(c.name + ': ' + (action === 'stop' ? '已停止' : '已启动'), 'info');
			else
				notify(c.name + ': 操作失败 — ' + (res.output || ''), 'danger');
			setTimeout(function() { self.refreshTable(); }, 800);
		}).catch(function(e) { notify(String(e), 'danger'); });
	},

	doAction: function(name, action) {
		var self = this;
		var verb = { start: '启动', stop: '停止', restart: '重启' }[action] || action;
		callAction(name, action).then(function(res) {
			res = res || {};
			if (res.ok || res.rc === 0)
				notify(name + ': ' + verb + '成功', 'info');
			else
				notify(name + ': ' + verb + '失败\n' + (res.output || ''), 'danger');
			setTimeout(function() { self.refreshTable(); }, 800);
		}).catch(function(e) { notify(String(e), 'danger'); });
	},

	batchDo: function(kind) {
		var self = this;
		var names = this.selNames();
		if (!names.length) return;

		if (kind === 'delete') {
			var oldCount = names.filter(function(n) { return /_old$/.test(n); }).length;
			ui.showModal('删除容器', [
				E('p', {}, '将删除以下 ' + names.length + ' 个容器（docker rm -f，不可恢复）:'),
				E('pre', { style: 'background:var(--dm-soft,#f5f6f8);border:1px solid rgba(128,128,128,.25);border-radius:6px;padding:8px;max-height:30vh;overflow:auto;font-size:11px' }, names.join('\n')),
				oldCount ? E('p', { style: 'color:#b45309' }, '其中 ' + oldCount + ' 个是 _old 旧容器，其对应的回滚镜像 tag（若有）也会一并删除。') : E('span'),
				E('div', { 'class': 'right' }, [
					E('button', { 'class': 'btn', click: ui.hideModal }, '取消'),
					E('button', {
						'class': 'btn cbi-button cbi-button-negative',
						style: 'margin-left:8px',
						click: function() {
							ui.hideModal();
							self.runBatch(names, 'remove', '删除');
						}
					}, '确认删除')
				])
			]);
			return;
		}

		if (kind === 'upgrade') {
			ui.showModal('升级容器', [
				E('p', {}, '对选中的 ' + names.length + ' 个容器逐个执行升级（compose: pull + up -d；非 compose：重建）:'),
				E('pre', { style: 'background:var(--dm-soft,#f5f6f8);border:1px solid rgba(128,128,128,.25);border-radius:6px;padding:8px;font-size:11px' }, names.join('\n')),
				E('p', { style: 'font-size:11px;opacity:.8' }, '先拉取新镜像，成功后才打 rollback-<时间> tag 并重建；拉取失败则不做任何改动。非 compose 容器会保留为 name_old 供回滚，compose 项目由 compose 自动替换容器。'),
				E('div', { 'class': 'right' }, [
					E('button', { 'class': 'btn', click: ui.hideModal }, '取消'),
					E('button', {
						'class': 'btn cbi-button cbi-button-apply',
						style: 'margin-left:8px',
						click: function() {
							ui.hideModal();
							self.runBatch(names, 'update', '升级');
						}
					}, '确认升级')
				])
			]);
			return;
		}

		if (kind === 'export') {
			this.exportSelected(names);
		}
	},

	runBatch: function(names, kind, label) {
		var self = this;
		var results = [];
		var i = 0;
		var progress = E('div', { style: 'font-size:12px;margin-bottom:8px' }, '准备…');
		ui.showModal(label + '中…', [ progress ]);

		function step() {
			if (i >= names.length) {
				var ok = results.filter(function(r) { return r.ok; }).length;
				var lines = results.map(function(r) {
					return (r.ok ? '✓ ' : '✗ ') + r.name + (r.ok ? '' : '\n' + (r.msg || ''));
				});
				ui.hideModal();
				ui.showModal(label + '完成 ' + ok + '/' + results.length, [
					E('pre', { style: 'white-space:pre-wrap;max-height:55vh;overflow:auto;background:#111;color:#d4d4d4;padding:12px;border-radius:4px;font-size:11px' },
						lines.join('\n\n')),
					E('div', { 'class': 'right' }, [
						E('button', { 'class': 'btn', click: function() { ui.hideModal(); self.selected = {}; self.refreshTable(); } }, '关闭并刷新')
					])
				]);
				return;
			}
			var name = names[i];
			progress.textContent = '(' + (i + 1) + '/' + names.length + ') ' + label + ' ' + name + ' …';
			var p = (kind === 'remove') ? callAction(name, 'remove') : callUpdate(name);
			p.then(function(res) {
				res = res || {};
				function done(r) {
					var ok = (r.ok === true);
					results.push({ name: name, ok: ok, msg: r.error || (ok ? (r.rollback_tag ? '回滚 tag: ' + r.rollback_tag : '') : (r.output || r.note)) });
					i++; step();
				}
				if (kind !== 'remove' && res.job) {
					progress.textContent = '(' + (i + 1) + '/' + names.length + ') ' + label + ' ' + name + ' … 后台执行中';
					waitJob(res.job, done);
					return;
				}
				done(res);
			}).catch(function(e) {
				results.push({ name: name, ok: false, msg: String(e) });
				i++; step();
			});
		}
		step();
	},

	exportSelected: function(names) {
		var self = this;
		notify('正在导出 ' + names.length + ' 个容器…', 'info');
		var out = { generated_at: new Date().toISOString(), containers: {} };
		var i = 0;
		function step() {
			if (i >= names.length) {
				var ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
				download('dockermort-export-' + ts + '.json', JSON.stringify(out, null, 2));
				notify('导出完成（' + names.length + ' 个）', 'info');
				return;
			}
			var name = names[i];
			callExport(name).then(function(res) {
				res = res || {};
				out.containers[name] = { inspect: res.inspect || null, compose: res.compose || null, error: res.error || null };
				i++; step();
			}).catch(function(e) {
				out.containers[name] = { error: String(e) };
				i++; step();
			});
		}
		step();
	},

	showLogs: function(name) {
		var body = E('div', {}, [
			E('div', { style: 'margin-bottom:8px;display:flex;gap:8px;align-items:center' }, [
				E('label', {}, '显示行数: '),
				E('select', { id: 'dockermort-tail', 'class': 'cbi-input-select' }, [
					E('option', { value: '100' }, '100'),
					E('option', { value: '200', selected: 'selected' }, '200'),
					E('option', { value: '500' }, '500'),
					E('option', { value: '1000' }, '1000')
				]),
				E('button', {
					'class': 'btn cbi-button cbi-button-action',
					style: 'padding:2px 10px;font-size:12px',
					click: function() { reload(); }
				}, '刷新')
			]),
			E('pre', {
				id: 'dockermort-logs',
				style: 'white-space:pre-wrap;max-height:60vh;overflow:auto;background:#111;color:#d4d4d4;padding:10px;border-radius:6px;font-size:11px'
			}, [ '加载中…' ])
		]);
		function reload() {
			var sel = document.getElementById('dockermort-tail');
			var tail = sel ? sel.value : '200';
			var preEl = document.getElementById('dockermort-logs');
			callLogs(name, tail).then(function(res) {
				res = res || {};
				preEl.textContent = res.output || res.error || '(空)';
				preEl.scrollTop = preEl.scrollHeight;
			}).catch(function(e) { preEl.textContent = String(e); });
		}
		ui.showModal('日志 — ' + name, [
			body,
			E('div', { 'class': 'right' }, [ E('button', { 'class': 'btn', click: ui.hideModal }, '关闭') ])
		]);
		reload();
	},

	openCreate: function() {
		var self = this;
		var inputCss = 'width:100%;font-family:monospace;font-size:12px';

		var cliBox = E('textarea', {
			placeholder: "例如:\ndocker run -d --name redis -p 6379:6379 -v /opt/redis:/data --restart unless-stopped redis:alpine",
			style: 'width:100%;height:64px;font-family:monospace;font-size:12px'
		});
		var parseResult = E('span', { style: 'margin-left:8px;font-size:12px' }, '');

		var fImage = E('input', { 'class': 'cbi-input-text', list: 'dockermort-imagelist', style: inputCss, placeholder: '例如: redis:alpine' });
		var fName = E('input', { 'class': 'cbi-input-text', style: inputCss, placeholder: '必填,作为 compose 项目名和容器名' });
		var fHost = E('input', { 'class': 'cbi-input-text', style: inputCss, placeholder: '可选' });
		var fUser = E('input', { 'class': 'cbi-input-text', style: inputCss, placeholder: '例如: 1000 或 root' });
		var fWorkdir = E('input', { 'class': 'cbi-input-text', style: inputCss, placeholder: '可选' });
		var fEntrypoint = E('input', { 'class': 'cbi-input-text', style: inputCss, placeholder: '可选,如: /bin/sh' });
		var fRestart = E('select', { 'class': 'cbi-input-select' }, [
			E('option', { value: 'unless-stopped', selected: 'selected' }, 'unless-stopped'),
			E('option', { value: 'always' }, 'always'),
			E('option', { value: 'no' }, 'no'),
			E('option', { value: 'on-failure' }, 'on-failure')
		]);
		var fNetwork = E('select', { 'class': 'cbi-input-select' }, [ E('option', { value: '' }, '(默认 bridge)') ]);
		var fPriv = E('input', { type: 'checkbox' });
		var fCmd = E('input', { 'class': 'cbi-input-text', style: inputCss, placeholder: '留空用镜像默认,例如: -c 或 sh -c "echo hi"' });

		callNetworks().then(function(res) {
			res = res || {};
			(res.networks || []).forEach(function(n) {
				fNetwork.appendChild(E('option', { value: n.name }, n.name + ' (' + (n.driver || '') + ')'));
			});
		});

		function dynRow(containerId, placeholder, value) {
			var c = document.getElementById(containerId);
			if (!c) return;
			var row = E('div', { style: 'display:flex;gap:6px;margin-bottom:6px' }, [
				E('input', {
					type: 'text', 'class': 'cbi-input-text',
					style: 'flex:1;font-family:monospace;font-size:12px',
					placeholder: placeholder,
					value: value || ''
				}),
				E('button', {
					'class': 'btn cbi-button cbi-button-negative',
					style: 'padding:0 10px',
					click: function() { c.removeChild(row); }
				}, '×')
			]);
			c.appendChild(row);
		}
		function dynAddBtn(label, id, ph) {
			return E('button', {
				'class': 'btn cbi-button cbi-button-neutral',
				style: 'font-size:11px;padding:1px 8px;margin:2px 0',
				click: function() { dynRow(id, ph, ''); }
			}, '+ ' + label);
		}
		function dynCollect(id) {
			var out = [];
			var inputs = document.getElementById(id).querySelectorAll('input');
			for (var i = 0; i < inputs.length; i++) {
				var v = inputs[i].value.trim();
				if (v) out.push(v);
			}
			return out;
		}
		function fillDyn(id, items, ph) {
			var c = document.getElementById(id);
			while (c.firstChild) c.removeChild(c.firstChild);
			(items || []).forEach(function(v) { dynRow(id, ph, v); });
		}
		function fieldRow(label, control, hint) {
			return E('div', { style: 'display:flex;align-items:flex-start;gap:10px;margin-bottom:6px' }, [
				E('label', { style: 'flex:0 0 110px;padding-top:5px;text-align:right;opacity:.85' }, label),
				E('div', { style: 'flex:1' }, [ control, hint ? E('div', { style: 'font-size:11px;opacity:.6;margin-top:2px' }, hint) : E('span') ])
			]);
		}

		function doParse() {
			var r = parseDockerRun(cliBox.value);
			var s = r.spec;
			if (s.image) fImage.value = s.image;
			if (s.name) fName.value = s.name;
			if (s.hostname) fHost.value = s.hostname;
			if (s.user) fUser.value = s.user;
			if (s.workdir) fWorkdir.value = s.workdir;
			if (s.entrypoint) fEntrypoint.value = s.entrypoint;
			if (s.restart) fRestart.value = s.restart;
			if (s.network) fNetwork.value = s.network;
			if (s.privileged) fPriv.checked = true;
			if (s.command) fCmd.value = s.command;
			fillDyn('dockermort-new-ports', s.ports, '8080:80 或 127.0.0.1:8080:80/tcp');
			fillDyn('dockermort-new-vols', s.volumes, '/宿主机:/容器[:ro]');
			fillDyn('dockermort-new-envs', s.env, 'KEY=VALUE');
			fillDyn('dockermort-new-caps', s.cap_add, '例如 NET_ADMIN');
			parseResult.textContent = r.unknown.length
				? '已解析,未识别的参数已忽略: ' + r.unknown.join(', ')
				: '解析完成,请检查表单后创建';
			parseResult.style.color = r.unknown.length ? '#b45309' : '#1f9d55';
		}

		var form = E('div', { style: 'max-height:62vh;overflow:auto;padding-right:6px' }, [
			E('div', { 'class': 'cbi-section-descr', style: 'margin-bottom:8px' },
				'创建后会生成 compose 文件到 /etc/docker-stacks/<名称>/docker-compose.yml 并 docker compose up -d。粘贴 docker run 命令可自动填表。'),
			cliBox,
			E('div', { style: 'margin:4px 0 12px' }, [
				E('button', { 'class': 'btn cbi-button cbi-button-action', click: doParse }, '解析填入'),
				parseResult
			]),
			fieldRow('镜像*', fImage),
			fieldRow('名称*', fName),
			fieldRow('主机名', fHost),
			fieldRow('用户', fUser),
			fieldRow('工作目录', fWorkdir),
			fieldRow('Entrypoint', fEntrypoint),
			fieldRow('重启策略', fRestart),
			fieldRow('网络', fNetwork),
			fieldRow('特权模式', fPriv, '等同 --privileged,慎用'),
			E('div', { style: 'margin:10px 0 4px;font-weight:bold' }, '端口映射'),
			E('div', { id: 'dockermort-new-ports' }),
			dynAddBtn('添加端口', 'dockermort-new-ports', '8080:80'),
			E('div', { style: 'margin:10px 0 4px;font-weight:bold' }, '挂载'),
			E('div', { id: 'dockermort-new-vols' }),
			dynAddBtn('添加挂载', 'dockermort-new-vols', '/host/path:/container/path'),
			E('div', { style: 'margin:10px 0 4px;font-weight:bold' }, '环境变量'),
			E('div', { id: 'dockermort-new-envs' }),
			dynAddBtn('添加变量', 'dockermort-new-envs', 'KEY=VALUE'),
			E('div', { style: 'margin:10px 0 4px;font-weight:bold' }, 'Capabilities'),
			E('div', { id: 'dockermort-new-caps' }),
			dynAddBtn('添加 cap', 'dockermort-new-caps', 'NET_ADMIN'),
			E('div', { style: 'margin:10px 0 4px;font-weight:bold' }, '启动命令(可选)'),
			fCmd
		]);

		ui.showModal('新建容器', [
			form,
			E('div', { 'class': 'right', style: 'margin-top:12px' }, [
				E('button', { 'class': 'btn', click: ui.hideModal }, '取消'),
				E('button', {
					'class': 'btn cbi-button cbi-button-apply',
					style: 'margin-left:8px',
					click: function() {
						var spec = {
							image: fImage.value.trim(),
							name: fName.value.trim(),
							hostname: fHost.value.trim(),
							user: fUser.value.trim(),
							workdir: fWorkdir.value.trim(),
							entrypoint: fEntrypoint.value.trim(),
							restart: fRestart.value,
							network: fNetwork.value,
							privileged: fPriv.checked,
							command: fCmd.value.trim(),
							ports: dynCollect('dockermort-new-ports'),
							volumes: dynCollect('dockermort-new-vols'),
							env: dynCollect('dockermort-new-envs'),
							cap_add: dynCollect('dockermort-new-caps')
						};
						if (!spec.image) { notify('镜像不能为空', 'warning'); return; }
						if (!spec.name) { notify('名称不能为空(将用作 compose 项目名)', 'warning'); return; }
						ui.hideModal();
						notify('正在创建 ' + spec.image + ' …', 'info');
						callCreate(spec).then(function(res) {
							res = res || {};
							if (res.ok) {
								notify('容器已创建并启动（compose: ' + (res.compose_file || '') + '）', 'info');
							} else {
								self.showOutput('创建失败', res);
							}
							self.refreshTable();
						}).catch(function(e) { notify(String(e), 'danger'); });
					}
				}, '创建并启动')
			])
		]);

		[ 'dockermort-new-ports', 'dockermort-new-vols', 'dockermort-new-envs', 'dockermort-new-caps' ].forEach(function(id) {
			var ph = { 'dockermort-new-ports': '8080:80', 'dockermort-new-vols': '/host:/container', 'dockermort-new-envs': 'KEY=VALUE', 'dockermort-new-caps': 'NET_ADMIN' }[id];
			dynRow(id, ph, '');
		});
	},

	showOutput: function(title, res) {
		var text = (res.error ? '错误: ' + res.error + '\n\n' : '') + (res.output || '(无输出)');
		if (res.ok === false) text = '【未成功】\n' + text;
		if (res.note) text += '\n\n' + res.note;
		ui.showModal(title, [
			E('pre', {
				style: 'white-space:pre-wrap;word-break:break-all;max-height:60vh;overflow:auto;background:#111;color:#d4d4d4;padding:12px;border-radius:4px;font-size:11px;line-height:1.45'
			}, [ text ]),
			E('div', { 'class': 'right' }, [
				E('button', {
					'class': 'btn cbi-button cbi-button-action',
					click: function() {
						if (navigator.clipboard) navigator.clipboard.writeText(text);
						notify('已复制到剪贴板', 'info');
					}
				}, '复制'),
				E('button', { 'class': 'btn', style: 'margin-left:6px', click: ui.hideModal }, '关闭')
			])
		]);
	},

	render: function() {
		var self = this;
		// 容器详情页删除成功后跳转到这里，提示经 sessionStorage 带过来
		try {
			var flash = sessionStorage.getItem('dm-flash');
			if (flash) {
				sessionStorage.removeItem('dm-flash');
				notify(flash, 'info');
			}
		} catch (e) {}
		var cmdInput = E('input', {
			type: 'text',
			'class': 'dm-inp',
			placeholder: '例如: docker ps -a --format "{{.Names}}"',
			style: 'flex:1;min-width:220px'
		});
		var cmdOut = E('pre', {
			style: 'display:none;white-space:pre-wrap;background:#111;color:#d4d4d4;padding:10px;border-radius:6px;font-size:11px;max-height:50vh;overflow:auto;margin-top:8px'
		});

		function runCmd() {
			var cmd = cmdInput.value.trim();
			if (!cmd) return;
			cmdOut.style.display = 'block';
			cmdOut.textContent = '$ ' + cmd + '\n执行中…';
			callExec(cmd).then(function(res) {
				res = res || {};
				var text = res.error ? ('错误: ' + res.error) : (res.output || '(无输出)');
				cmdOut.textContent = '$ ' + cmd + '\n' + text;
				self.refreshTable();
			}).catch(function(e) { cmdOut.textContent = '错误: ' + e; });
		}
		cmdInput.addEventListener('keydown', function(ev) { if (ev.key === 'Enter') runCmd(); });

		var searchInput = E('input', {
			type: 'text',
			'class': 'dm-inp',
			placeholder: '搜索容器 / 镜像 / 端口…',
			style: 'width:180px;padding-left:10px;background:var(--dm-panel)'
		});
		searchInput.addEventListener('input', function() {
			self.filter = searchInput.value;
			self.renderRows();
			self.updateSelectAll();
		});

		this.refreshTable();
		poll.add(function() { return self.refreshTable(); }, 5);
		callImages().then(function(res) {
			var dl = document.getElementById('dockermort-imagelist');
			if (!dl || !res || !res.images) return;
			var seen = {};
			res.images.forEach(function(img) {
				if (seen[img.ref]) return;
				seen[img.ref] = 1;
				dl.appendChild(E('option', { value: img.ref }));
			});
		});

		return E('div', { 'class': 'dockermort' }, [
			E('link', { 'rel': 'stylesheet', 'href': L.resource('dockermort/dockermort.css') + '?v=20261204d' }),
			E('h2', { style: 'margin:0.4em 0 0.5em;font-size:18px' }, '容器'),
			E('div', { 'class': 'dm-panel' }, [
				E('div', { 'class': 'dm-panel-h' }, [
					E('span', { 'class': 't' }, [ '全部容器', E('small', { id: 'dm-summary' }, '加载中…') ]),
					E('span', { style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap' }, [
						searchInput,
						E('button', {
							'class': 'dm-btn',
							click: function() { self.refreshTable(); }
						}, '刷新'),
						E('button', {
							'class': 'dm-btn dm-btn-pri',
							click: function() { self.openCreate(); }
						}, '+ 新建容器')
					])
				]),
				E('div', { 'class': 'dm-tablewrap' }, [
					E('table', { 'class': 'dm-table' }, [
						E('thead', {}, E('tr', {}, [
							E('th', { style: 'width:34px' }, [
								E('input', {
									'class': 'dm-chk', type: 'checkbox', id: 'dm-select-all', 'aria-label': '全选',
									change: function(ev) { self.toggleSelectAll(ev.target.checked); }
								})
							]),
							E('th', {}, '容器'),
							E('th', {}, '状态'),
							E('th', {}, '网络'),
							E('th', {}, '端口'),
							E('th', { style: 'width:110px' }, '操作')
						])),
						E('tbody', { id: 'dm-rows' })
					])
				]),
				E('div', { 'class': 'dm-batchbar', id: 'dm-batchbar' }, [
					E('span', {}, [ '已选 ', E('span', { 'class': 'dm-sel-n', id: 'dm-sel-n' }, '0'), ' 项' ]),
					E('button', { 'class': 'dm-btn dm-btn-danger', id: 'dm-batch-del', disabled: 'disabled', click: function() { self.batchDo('delete'); } }, '删除'),
					E('button', { 'class': 'dm-btn', id: 'dm-batch-upgrade', disabled: 'disabled', click: function() { self.batchDo('upgrade'); } }, '升级'),
					E('button', { 'class': 'dm-btn', id: 'dm-batch-export', disabled: 'disabled', click: function() { self.batchDo('export'); } }, '导出'),
					E('span', { 'class': 'dm-hint' }, '删除=docker rm -f · 升级=pull + 重建/compose up · 导出=打包 inspect+compose 为 JSON')
				])
			]),

			E('div', { 'class': 'dm-panel' }, [
				E('div', { 'class': 'dm-panel-h' }, [ E('span', { 'class': 't' }, 'Docker 命令行') ]),
				E('div', { 'class': 'dm-panel-b' }, [
					E('p', { style: 'opacity:.75;margin:0 0 8px;font-size:12px' },
						'仅限 docker 开头的单条命令,禁用管道/重定向/链接;以 root 执行,120 秒超时,输出上限 256KB。'),
					E('div', { style: 'display:flex;gap:8px' }, [ cmdInput, E('button', { 'class': 'dm-btn dm-btn-pri', click: runCmd }, '执行') ]),
					cmdOut
				])
			]),

			E('datalist', { id: 'dockermort-imagelist' })
		]);
	}
});
