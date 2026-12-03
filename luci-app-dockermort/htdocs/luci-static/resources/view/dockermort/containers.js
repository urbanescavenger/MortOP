'use strict';
'require view';
'require rpc';
'require dom';
'require ui';
'require poll';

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

var callList     = rpc.declare({ object: 'dockermort', method: 'list',         expect: {} });
var callAction   = rpc.declare({ object: 'dockermort', method: 'action',       params: [ 'name', 'action' ], expect: {} });
var callLogs     = rpc.declare({ object: 'dockermort', method: 'logs',         params: [ 'name', 'tail' ],   expect: {} });
var callExec     = rpc.declare({ object: 'dockermort', method: 'exec',         params: [ 'cmd' ],            expect: {} });
var callUpdate   = rpc.declare({ object: 'dockermort', method: 'update',       params: [ 'name' ],           expect: {} });
var callExport   = rpc.declare({ object: 'dockermort', method: 'export',       params: [ 'name' ],           expect: {} });
var callNetworks = rpc.declare({ object: 'dockermort', method: 'networks',     expect: {} });
var callCreate   = rpc.declare({ object: 'dockermort', method: 'create',       params: [ 'spec' ],           expect: {} });
var callImages   = rpc.declare({ object: 'dockermort', method: 'images',       expect: {} });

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

function pre(text) {
	return E('pre', {
		style: 'white-space:pre-wrap;word-break:break-all;max-height:60vh;overflow:auto;' +
		       'background:#111;color:#d4d4d4;padding:12px;border-radius:4px;font-size:12px;line-height:1.45;'
	}, [ text ]);
}

function stateBadge(state) {
	var color = state === 'running' ? '#2e9e5b' : (state === 'paused' ? '#c8a020' : '#c0504d');
	return E('span', {
		style: 'display:inline-block;padding:2px 10px;border-radius:10px;font-size:12px;color:#fff;background:' + color
	}, state || '?');
}

function fieldRow(label, control, hint) {
	return E('div', {
		style: 'display:flex;align-items:flex-start;gap:10px;margin-bottom:6px'
	}, [
		E('label', { style: 'flex:0 0 110px;padding-top:5px;text-align:right;opacity:.85' }, label),
		E('div', { style: 'flex:1' }, [
			control,
			hint ? E('div', { style: 'font-size:11px;opacity:.6;margin-top:2px' }, hint) : E('span')
		])
	]);
}

function dynAddRow(containerId, placeholder, value) {
	var c = document.getElementById(containerId);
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
	return row;
}

function dynCollect(containerId) {
	var out = [];
	var rows = document.getElementById(containerId).querySelectorAll('input');
	for (var i = 0; i < rows.length; i++) {
		var v = rows[i].value.trim();
		if (v) out.push(v);
	}
	return out;
}

// Parse `docker run ...` / `docker create ...` into a spec object.
// Client-side, best-effort; unknown flags are reported, not applied.
function parseDockerRun(line) {
	var spec = { ports: [], volumes: [], env: [], cap_add: [] };
	var unknown = [];

	line = (line || '').replace(/\\\r?\n/g, ' ').trim();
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

	containers: [],
	images: [],

	refreshTable: function() {
		var self = this;
		return callList().then(function(res) {
			if (res && res.containers) {
				self.containers = res.containers;
				self.renderRows();
			} else if (res && res.error) {
				notify('列表获取失败: ' + res.error, 'danger');
			}
		}).catch(function(e) { notify('列表获取失败: ' + e, 'danger'); });
	},

	refreshAll: function() {
		return this.refreshTable();
	},

	renderRows: function() {
		var self = this;
		var tbody = document.getElementById('dockermort-rows');
		if (!tbody) return;
		while (tbody.firstChild) tbody.removeChild(tbody.firstChild);

		var running = 0;
		this.containers.forEach(function(c) { if (c.state === 'running') running++; });
		var summary = document.getElementById('dockermort-summary');
		if (summary)
			summary.textContent = this.containers.length + ' 个容器 · ' + running + ' 运行中';

		this.containers.forEach(function(c) {
			var isRunning = c.state === 'running';

			function btn(label, cls, handler) {
				return E('button', {
					'class': 'btn cbi-button ' + cls,
					style: 'margin:2px;font-size:12px;padding:3px 10px;',
					click: handler
				}, label);
			}

			var actions = [];
			if (isRunning) {
				actions.push(btn('停止', 'cbi-button-negative', function() { self.doAction(c.name, 'stop'); }));
				actions.push(btn('重启', 'cbi-button-action', function() { self.doAction(c.name, 'restart'); }));
			} else {
				actions.push(btn('启动', 'cbi-button-positive', function() { self.doAction(c.name, 'start'); }));
			}
			actions.push(btn('日志', 'cbi-button-neutral', function() { self.showLogs(c.name); }));
			actions.push(btn('一键更新', 'cbi-button-apply', function() { self.doUpdate(c); }));
			actions.push(btn('导出', 'cbi-button-neutral', function() { self.doExport(c.name); }));

			var composeCell = c.compose
				? E('span', { title: 'compose project: ' + c.compose + '\nservice: ' + (c.compose_service || '') },
					'⚓ ' + c.compose)
				: '—';

			var ports = c.ports || '—';
			if (ports.length > 90) ports = ports.slice(0, 90) + '…';

			tbody.appendChild(E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td' }, [
					E('a', {
						href: L.url('admin/services/dockermort/container', c.name),
						style: 'font-weight:700;text-decoration:none;color:#4a7dc9;border-bottom:1px dotted currentColor'
					}, c.name),
					E('br'),
					E('span', { style: 'font-size:11px;opacity:.7;word-break:break-all' }, c.image)
				]),
				E('td', { 'class': 'td' }, [ stateBadge(c.state), E('br'), E('span', { style: 'font-size:11px;opacity:.75' }, c.status || '') ]),
				E('td', { 'class': 'td', style: 'font-size:11px;max-width:260px;word-break:break-all' }, ports),
				E('td', { 'class': 'td', style: 'font-size:12px' }, [ composeCell ]),
				E('td', { 'class': 'td', style: 'white-space:nowrap' }, actions)
			]));
		}, this);
	},

	doAction: function(name, action) {
		var self = this;
		var verb = { start: '启动', stop: '停止', restart: '重启' }[action] || action;
		callAction(name, action).then(function(res) {
			res = res || {};
			if (res.rc === 0)
				notify(name + ': ' + verb + '成功', 'info');
			else
				notify(name + ': ' + verb + '失败\n' + (res.output || ''), 'danger');
			setTimeout(function() { self.refreshTable(); }, 800);
		}).catch(function(e) { notify(String(e), 'danger'); });
	},

	showLogs: function(name) {
		var self = this;
		var body = E('div', {}, [
			E('div', { style: 'margin-bottom:8px' }, [
				E('label', {}, '显示行数: '),
				E('select', { id: 'dockermort-tail' }, [
					E('option', { value: '100' }, '100'),
					E('option', { value: '200', selected: 'selected' }, '200'),
					E('option', { value: '500' }, '500'),
					E('option', { value: '1000' }, '1000')
				]),
				' ',
				E('button', {
					'class': 'btn cbi-button cbi-button-action',
					style: 'padding:2px 10px;font-size:12px;margin-left:6px',
					click: function() { reload(); }
				}, '刷新')
			]),
			E('pre', {
				id: 'dockermort-logs',
				style: 'white-space:pre-wrap;max-height:60vh;overflow:auto;background:#111;color:#d4d4d4;padding:10px;border-radius:4px;font-size:12px'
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
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'btn', click: ui.hideModal }, '关闭')
			])
		]);
		reload();
	},

	doUpdate: function(c) {
		var self = this;
		var warning = c.compose
			? '将执行:docker compose pull + up -d --no-deps(compose 项目 ' + c.compose + ' / 服务 ' + (c.compose_service || c.name) + '),容器会短暂中断并用新镜像重建。'
			: '该容器不是 compose 管理的,将 pull 新镜像后按 inspect 信息重建容器(端口/挂载/环境变量会保留,自定义 command 保留;极端自定义参数可能丢失)。';
		ui.showModal('一键更新 — ' + c.name, [
			E('p', {}, warning),
			E('p', { style: 'opacity:.75' }, '执行时间取决于镜像大小,期间请勿关闭页面。'),
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'btn', click: ui.hideModal }, '取消'),
				E('button', {
					'class': 'btn cbi-button cbi-button-apply',
					style: 'margin-left:8px',
					click: function() {
						ui.hideModal();
						notify('正在更新 ' + c.name + ' …', 'info');
						callUpdate(c.name).then(function(res) {
							res = res || {};
							self.showOutput('更新结果 — ' + c.name, res);
							self.refreshTable();
						}).catch(function(e) { notify(String(e), 'danger'); });
					}
				}, '确认更新')
			])
		]);
	},

	showOutput: function(title, res) {
		var text = (res.error ? '错误: ' + res.error + '\n\n' : '') + (res.output || '(无输出)');
		if (res.ok === false) text = '【可能失败】\n' + text;
		ui.showModal(title, [
			pre(text),
			E('div', { 'class': 'right' }, [
				E('button', {
					'class': 'btn cbi-button cbi-button-action',
					click: function() {
						navigator.clipboard && navigator.clipboard.writeText(text);
						notify('已复制到剪贴板', 'info');
					}
				}, '复制'),
				' ',
				E('button', { 'class': 'btn', click: ui.hideModal }, '关闭')
			])
		]);
	},

	doExport: function(name) {
		callExport(name).then(function(res) {
			res = res || {};
			if (res.error) { notify('导出失败: ' + res.error, 'danger'); return; }
			var inspectTxt = res.inspect || '';
			var composeTxt = res.compose || '';
			ui.showModal('导出配置 — ' + name, [
				E('p', { style: 'opacity:.75' }, 'inspect JSON 为 docker 原始输出;compose YAML 为根据inspect 生成的草稿(端口/挂载/环境变量/网络),用作备份参考,导入前请人工核对。compose 可能含环境变量原值(含密码),注意保管。'),
				E('h4', {}, 'docker-compose.yml(草稿)'),
				pre(composeTxt),
				E('div', { style: 'margin:6px 0 12px' }, [
					E('button', {
						'class': 'btn cbi-button cbi-button-apply',
						click: function() { download(name + '.compose.yml', composeTxt); }
					}, '下载 compose.yml'),
					E('button', {
						'class': 'btn cbi-button cbi-button-action',
						style: 'margin-left:8px',
						click: function() { download(name + '.inspect.json', inspectTxt); }
					}, '下载 inspect.json')
				]),
				E('div', { 'class': 'right' }, [
					E('button', { 'class': 'btn', click: ui.hideModal }, '关闭')
				])
			]);
		}).catch(function(e) { notify(String(e), 'danger'); });
	},

	openCreate: function() {
		var self = this;
		var inputCss = 'width:100%;font-family:monospace;font-size:12px';

		// --- CLI paste box ---
		var cliBox = E('textarea', {
			placeholder: "例如:\ndocker run -d --name redis -p 6379:6379 -v /opt/redis:/data --restart unless-stopped redis:alpine",
			style: 'width:100%;height:64px;font-family:monospace;font-size:12px'
		});
		var parseResult = E('span', { style: 'margin-left:8px;font-size:12px' }, '');

		// --- form fields ---
		var fImage = E('input', { 'class': 'cbi-input-text', list: 'dockermort-imagelist', style: inputCss, placeholder: '例如: redis:alpine' });
		var fName = E('input', { 'class': 'cbi-input-text', style: inputCss, placeholder: '留空随机生成' });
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

		function addDynButton(label, containerId, placeholder) {
			return E('button', {
				'class': 'btn cbi-button cbi-button-neutral',
				style: 'font-size:11px;padding:1px 8px;margin:2px 0',
				click: function() { dynAddRow(containerId, placeholder, ''); }
			}, '+ ' + label);
		}
		function clearDyn(id) {
			var c = document.getElementById(id);
			while (c.firstChild) c.removeChild(c.firstChild);
		}
		function fillDyn(id, arr, placeholder) {
			clearDyn(id);
			(arr || []).forEach(function(v) { dynAddRow(id, placeholder, v); });
		}

		function doParse() {
			var line = cliBox.value;
			if (!line.trim()) { parseResult.textContent = '请先粘贴命令'; return; }
			var r = parseDockerRun(line);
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
				: '解析完成,请检查表单后确认';
			parseResult.style.color = r.unknown.length ? '#c8a020' : '#2e9e5b';
		}

		var form = E('div', { style: 'max-height:62vh;overflow:auto;padding-right:6px' }, [
			E('div', { 'class': 'cbi-section-descr', style: 'margin-bottom:8px' },
				'粘贴一条 docker run 命令,自动填表;或者直接手填。加 -d 可省略(创建后总是后台运行)。'),
			cliBox,
			E('div', { style: 'margin:4px 0 12px' }, [
				E('button', { 'class': 'btn cbi-button cbi-button-action', click: doParse }, '解析填入'),
				parseResult
			]),
			fieldRow('镜像*', fImage),
			fieldRow('名称', fName),
			fieldRow('主机名', fHost),
			fieldRow('用户', fUser),
			fieldRow('工作目录', fWorkdir),
			fieldRow('Entrypoint', fEntrypoint),
			fieldRow('重启策略', fRestart),
			fieldRow('网络', fNetwork),
			fieldRow('特权模式', fPriv, '等同 --privileged,慎用'),
			E('div', { style: 'margin:10px 0 4px;font-weight:bold' }, '端口映射'),
			E('div', { id: 'dockermort-new-ports' }),
			addDynButton('添加端口', 'dockermort-new-ports', '8080:80'),
			E('div', { style: 'margin:10px 0 4px;font-weight:bold' }, '挂载'),
			E('div', { id: 'dockermort-new-vols' }),
			addDynButton('添加挂载', 'dockermort-new-vols', '/host/path:/container/path'),
			E('div', { style: 'margin:10px 0 4px;font-weight:bold' }, '环境变量'),
			E('div', { id: 'dockermort-new-envs' }),
			addDynButton('添加变量', 'dockermort-new-envs', 'KEY=VALUE'),
			E('div', { style: 'margin:10px 0 4px;font-weight:bold' }, 'Capabilities'),
			E('div', { id: 'dockermort-new-caps' }),
			addDynButton('添加 cap', 'dockermort-new-caps', 'NET_ADMIN'),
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
						ui.hideModal();
						notify('正在创建 ' + spec.image + ' …', 'info');
						callCreate(spec).then(function(res) {
							res = res || {};
							if (res.ok) {
								notify('容器已创建并启动', 'info');
							} else {
								self.showOutput('创建失败', res);
							}
							self.refreshAll();
						}).catch(function(e) { notify(String(e), 'danger'); });
					}
				}, '创建并启动')
			])
		]);

		// 默认各放一行空白
		[ 'dockermort-new-ports', 'dockermort-new-vols', 'dockermort-new-envs', 'dockermort-new-caps' ].forEach(function(id) {
			var ph = { 'dockermort-new-ports': '8080:80', 'dockermort-new-vols': '/host:/container', 'dockermort-new-envs': 'KEY=VALUE', 'dockermort-new-caps': 'NET_ADMIN' }[id];
			dynAddRow(id, ph, '');
		});
	},

	render: function() {
		var self = this;
		var cmdInput = E('input', {
			type: 'text',
			'class': 'cbi-input-text',
			placeholder: '例如: docker ps -a --format "{{.Names}}"    或    docker compose -f /etc/docker-stacks/portainer/docker-compose.yml ps',
			style: 'width:100%;font-family:monospace'
		});
		var cmdOut = E('pre', {
			style: 'display:none;white-space:pre-wrap;background:#111;color:#d4d4d4;padding:10px;border-radius:4px;font-size:12px;max-height:50vh;overflow:auto;margin-top:8px'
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

		var view = E('div', { 'class': 'dockermort cbi-map' }, [ E('style', {}, COMPACT_CSS),
			E('h2', {}, '容器'),
			E('div', { 'class': 'cbi-section' }, [
				E('div', { style: 'display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px' }, [
					E('h3', { style: 'margin:0' }, '容器'),
					E('div', {}, [
						E('span', { id: 'dockermort-summary', style: 'margin-right:10px;opacity:.8' }, '加载中…'),
						E('button', {
							'class': 'btn cbi-button cbi-button-apply',
							style: 'padding:2px 12px;margin-right:6px',
							click: function() { self.openCreate(); }
						}, '+ 新建容器'),
						E('button', {
							'class': 'btn cbi-button cbi-button-action',
							style: 'padding:2px 12px',
							click: function() { self.refreshTable(); }
						}, '刷新')
					])
				]),
				E('table', { 'class': 'table', style: 'width:100%;margin-top:8px' }, [
					E('thead', {}, E('tr', { 'class': 'tr table-titles' }, [
						E('th', { 'class': 'th', style: 'width:26%' }, '容器 / 镜像'),
						E('th', { 'class': 'th', style: 'width:13%' }, '状态'),
						E('th', { 'class': 'th', style: 'width:26%' }, '端口'),
						E('th', { 'class': 'th', style: 'width:11%' }, 'Compose'),
						E('th', { 'class': 'th', style: 'width:24%' }, '操作')
					])),
					E('tbody', { id: 'dockermort-rows' })
				])
			]),

			E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, 'Docker 命令行'),
				E('p', { style: 'opacity:.75;margin-top:0' },
					'仅限 docker 开头的单条命令,禁用管道/重定向/链接;以 root 执行,120 秒超时,输出上限 256KB。'),
				E('div', { style: 'display:flex;gap:8px' }, [
					cmdInput,
					E('button', { 'class': 'btn cbi-button cbi-button-apply', click: runCmd }, '执行')
				]),
				cmdOut
			]),

			E('datalist', { id: 'dockermort-imagelist' })
		]);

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

		poll.add(function() { return self.refreshTable(); }, 5);
		this.refreshTable();

		return view;
	}
});

