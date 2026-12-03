'use strict';
'require view';
'require rpc';
'require ui';
'require fs';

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
	+ '.mortdocker .md-label { display:inline-block; width:170px; padding-top:6px; vertical-align:top; opacity:.85; }'
	+ '.mortdocker .md-input { width:420px; max-width:60vw; font-family:monospace; font-size:12px; }'
	+ '.mortdocker .md-hint { font-size:11px; opacity:.6; margin-top:2px; }'
	+ '.mortdocker .md-warn { color:#c0504d; }'
	+ '@media (max-width: 700px) {'
	+ '  .mortdocker table.table td, .mortdocker table.table th { padding:3px 6px !important; font-size:11px !important; }'
	+ '  .mortdocker table.table { min-width:560px; }'
	+ '  .mortdocker h2 { font-size:16px; }'
	+ '}';
	+ '.mortdocker .md-dir { padding:5px 10px; cursor:pointer; border-bottom:1px solid rgba(128,128,128,.15); font-family:monospace; font-size:12px; }'
	+ '.mortdocker .md-dir:hover { background: rgba(128,128,128,.15); }'
	+ '.mortdocker .md-dir.up { color:#3b6fd6; font-weight:600; }';

var callStatus    = rpc.declare({ object: 'mortdocker', method: 'status',         expect: {} });
var callFix       = rpc.declare({ object: 'mortdocker', method: 'docker0_fix',    expect: {} });
var callAutoStart = rpc.declare({ object: 'mortdocker', method: 'set_auto_start', params: [ 'enabled' ], expect: {} });
var callConfigGet = rpc.declare({ object: 'mortdocker', method: 'config_get',     expect: {} });
var callConfigSet = rpc.declare({ object: 'mortdocker', method: 'config_set',     params: [ 'cfg' ],     expect: {} });
var callDockerd   = rpc.declare({ object: 'mortdocker', method: 'dockerd_action', params: [ 'action' ],  expect: {} });
var callNetHealth = rpc.declare({ object: 'mortdocker', method: 'networks_health', expect: {} });

function gatewayOfSubnet(subnet) {
	var m = subnet.match(/^([0-9.]+)\.([0-9]+)\.([0-9]+)\.([0-9]+)\/(\d+)/);
	if (!m) return null;
	return m[1] + '.' + m[2] + '.' + m[3] + '.1/' + m[5];
}

function rebuildBipOptions(selectEl, networks, savedBip) {
	if (!selectEl) return;
	while (selectEl.firstChild) selectEl.removeChild(selectEl.firstChild);
	selectEl.appendChild(E('option', { value: '' }, '(不设置,用 dockerd 默认)'));
	(networks || []).forEach(function(n) {
		if (!n.subnet) return;
		var isDocker0 = (n.bridge === 'docker0');
		var gw = gatewayOfSubnet(n.subnet);
		if (!gw) return;
		var label = (n.name === 'bridge' ? 'docker0' : n.name) + ' — ' + n.subnet;
		if (isDocker0) {
			label += '(默认网桥)';
			selectEl.appendChild(E('option', { value: gw }, label));
		} else {
			label += '(占用中,不可选)';
			selectEl.appendChild(E('option', { value: '', disabled: 'disabled' }, label));
		}
	});
	selectEl.appendChild(E('option', { value: '__custom__' }, '自定义…'));
	var opts = [];
	for (var i = 0; i < selectEl.options.length; i++)
		opts.push(selectEl.options[i].value);
	if (savedBip && opts.indexOf(savedBip) >= 0) {
		selectEl.value = savedBip;
	} else if (savedBip) {
		selectEl.value = '__custom__';
		var bi = document.getElementById('md-bip');
		if (bi) { bi.value = savedBip; bi.style.display = 'inline-block'; }
	} else {
		selectEl.value = '';
	}
}

function notify(msg, level) {
	ui.addNotification(null, E('p', {}, msg), level || 'info');
}

function badge(ok, yes, no) {
	return E('span', {
		style: 'display:inline-block;padding:2px 10px;border-radius:10px;font-size:12px;color:#fff;background:' + (ok ? '#2e9e5b' : '#c0504d')
	}, ok ? yes : no);
}

function row(label, valueNode) {
	return E('tr', { 'class': 'tr' }, [
		E('td', { 'class': 'td left', style: 'width:220px;font-weight:bold' }, label),
		E('td', { 'class': 'td left' }, [ valueNode ])
	]);
}

function addDynRow(containerId, value, placeholder) {
	var c = document.getElementById(containerId);
	var rowEl = E('div', { style: 'display:flex;gap:6px;margin-bottom:4px' }, [
		E('input', {
			type: 'text', 'class': 'cbi-input-text md-input',
			style: 'font-family:monospace;font-size:12px',
			placeholder: placeholder || '',
			value: value || ''
		}),
		E('button', {
			'class': 'btn cbi-button cbi-button-negative',
			style: 'padding:0 10px;height:26px',
			click: function() { c.removeChild(rowEl); }
		}, '×')
	]);
	c.appendChild(rowEl);
}

function collectList(containerId) {
	var out = [];
	var inputs = document.getElementById(containerId).querySelectorAll('input');
	for (var i = 0; i < inputs.length; i++) {
		var v = inputs[i].value.trim();
		if (v) out.push(v);
	}
	return out;
}

function clearList(containerId) {
	var c = document.getElementById(containerId);
	while (c.firstChild) c.removeChild(c.firstChild);
}

function fillList(containerId, items, placeholder) {
	clearList(containerId);
	(items || []).forEach(function(v) { addDynRow(containerId, v, placeholder); });
	if ((items || []).length === 0)
		addDynRow(containerId, '', placeholder);
}

function listField(label, containerId, placeholder, hint) {
	return E('div', { style: 'margin-bottom:8px' }, [
		E('span', { 'class': 'md-label' }, label),
		E('div', { style: 'display:inline-block;vertical-align:top;min-width:420px' }, [
			E('div', { id: containerId }),
			E('button', {
				'class': 'btn cbi-button cbi-button-neutral',
				style: 'font-size:11px;padding:1px 10px;margin-top:2px',
				click: function() { addDynRow(containerId, '', placeholder); }
			}, '+ 添加'),
			hint ? E('div', { 'class': 'md-hint' }, hint) : E('span')
		])
	]);
}

return view.extend({

	status: null,
	cfgOriginal: null,

	load: function() {
		return callStatus();
	},

	render: function(status) {
		var self = this;
		this.status = status || {};
		var s = this.status;

		// ---- dockerd 服务 section
		var autoStartBtn = E('button', {
			'class': 'btn cbi-button ' + (s.auto_start ? 'cbi-button-negative' : 'cbi-button-positive'),
			click: function() { self.toggleAutoStart(); }
		}, s.auto_start ? '开机自启:已启用(点击关闭)' : '开机自启:已关闭(点击启用)');

		var daemonTable = E('table', { 'class': 'table cbi-section-table' }, [
			row('运行状态', s.running ? badge(true, '运行中', '') : badge(false, '', '未运行')),
			row('版本', s.version || '—'),
			row('数据目录', E('code', {}, s.data_root || '—')),
			row('开机自启', autoStartBtn)
		]);

		// ---- 全局配置 section (editable)
		var fDataRoot = E('input', { 'class': 'cbi-input-text md-input', id: 'md-dataroot', placeholder: '/opt/docker/', style: 'width:320px;max-width:48vw' });
		var fDataRootBrowse = E('button', {
			'class': 'cbi-button cbi-button-action',
			style: 'margin-left:6px;vertical-align:middle',
			click: function() { self.browseDir(fDataRoot.value); }
		}, '浏览…');
		var d0 = s.docker0 || {};
		var docker0ok = !!(d0.present && d0.up && d0.addr);
		var fBipSelect = E('select', { 'class': 'cbi-input-select', id: 'md-bip-select' });
		var fBip = E('input', { 'class': 'cbi-input-text md-input', id: 'md-bip', placeholder: '172.17.0.1/16', style: 'display:none;margin-top:4px' });
		fBipSelect.addEventListener('change', function() {
			fBip.style.display = fBipSelect.value === '__custom__' ? 'inline-block' : 'none';
		});
		var docker0Warn = null;
		if (!docker0ok) {
			var d0state = !d0.present ? '不存在' : (d0.up ? '存在但未配置地址' : '存在但 DOWN');
			docker0Warn = E('div', {
				style: 'margin-top:6px;padding:6px 10px;border:1px solid rgba(200,80,60,.5);border-radius:6px;background:rgba(200,80,60,.1);font-size:12px'
			}, [
				E('strong', {}, '⚠ 未检测到可用的 docker0(' + d0state + ')'),
				E('span', {}, ' —— 使用默认 bridge 网络的容器会全部异常。'),
				E('button', {
					'class': 'btn cbi-button cbi-button-apply',
					style: 'margin-left:8px;font-size:11px;padding:1px 10px',
					click: function() { self.fixDocker0(); }
				}, '修复 docker0')
			]);
		}
		var fLog = E('select', { 'class': 'cbi-input-select', id: 'md-loglevel' }, [
			E('option', { value: 'debug' }, 'debug'),
			E('option', { value: 'info' }, 'info'),
			E('option', { value: 'warn', selected: 'selected' }, 'warn'),
			E('option', { value: 'error' }, 'error'),
			E('option', { value: 'fatal' }, 'fatal')
		]);
		var fStorage = E('select', { 'class': 'cbi-input-select', id: 'md-storage' }, [
			E('option', { value: '' }, '(默认 overlay2)'),
			E('option', { value: 'overlay2' }, 'overlay2'),
			E('option', { value: 'fuse-overlayfs' }, 'fuse-overlayfs'),
			E('option', { value: 'vfs' }, 'vfs'),
			E('option', { value: 'btrfs' }, 'btrfs'),
			E('option', { value: 'zfs' }, 'zfs')
		]);
		var fIpt = E('input', { type: 'checkbox', id: 'md-iptables' });
		var fIpt6 = E('input', { type: 'checkbox', id: 'md-ip6tables' });

		var globalSection = E('div', { 'class': 'cbi-section' }, [
			E('h3', {}, '全局配置'),
			E('p', { style: 'opacity:.75;margin-top:0' }, '对应 /etc/config/dockerd(uci 的 dockerd.globals),修改后需重启 dockerd 生效。'),

			E('div', { style: 'margin-bottom:8px' }, [
				E('span', { 'class': 'md-label' }, '数据目录'),
				E('div', { style: 'display:inline-block;vertical-align:top' }, [
				E('span', { style: 'display:inline-flex' }, [ fDataRoot, fDataRootBrowse ]),
					E('div', { 'class': 'md-hint md-warn' }, '改了不会自动迁移数据:需先停 dockerd,把旧目录整体 mv 到新路径再启动,否则 dockerd 会看到一个空目录(容器/镜像全部“消失”)')
				])
			]),
			E('div', { style: 'margin-bottom:8px' }, [
				E('span', { 'class': 'md-label' }, '默认网桥 bip'),
				E('div', { style: 'display:inline-block;vertical-align:top' }, [
					E('div', {}, [ fBipSelect ]),
					fBip,
					E('div', { 'class': 'md-hint' }, 'docker0 的地址段,默认 172.17.0.1/16;选“不设置”则不写入配置'),
					docker0Warn || E('span')
				])
			]),
			E('div', { style: 'margin-bottom:8px' }, [
				E('span', { 'class': 'md-label' }, '日志级别'),
				fLog
			]),
			E('div', { style: 'margin-bottom:8px' }, [
				E('span', { 'class': 'md-label' }, '存储驱动'),
				fStorage
			]),
			E('div', { style: 'margin-bottom:8px' }, [
				E('span', { 'class': 'md-label' }, 'DNS'),
				E('div', { style: 'display:inline-block;vertical-align:top;min-width:420px' }, [
					E('div', { id: 'md-dns-list' }),
					E('button', {
						'class': 'btn cbi-button cbi-button-neutral',
						style: 'font-size:11px;padding:1px 10px;margin-top:2px',
						click: function() { addDynRow('md-dns-list', '', '192.168.31.158'); }
					}, '+ 添加')
				])
			]),
			listField('Registry 镜像', 'md-mirrors-list', 'https://hub-mirror.c.163.com', '每个镜像一个地址,必须 http(s):// 开头;留空 = 不使用镜像'),
			listField('客户端连接', 'md-hosts-list', 'unix:///var/run/docker.sock',
				'sock 之外一般不用动;加 tcp://0.0.0.0:2375 等于把 docker 控制权交给整个局域网,务必谨慎'),
			E('div', { style: 'margin-bottom:8px' }, [
				E('span', { 'class': 'md-label' }, '防火墙'),
				E('label', { style: 'display:inline-block;margin-right:14px' }, [ fIpt, ' iptables' ]),
				E('label', { style: 'display:inline-block' }, [ fIpt6, ' ip6tables' ])
			]),

			E('div', { style: 'margin-top:10px' }, [
				E('button', {
					'class': 'btn cbi-button cbi-button-neutral',
					click: function() { self.saveConfig(false); }
				}, '仅保存'),
				E('button', {
					'class': 'btn cbi-button cbi-button-apply',
					style: 'margin-left:8px',
					click: function() { self.saveConfig(true); }
				}, '保存并重启 dockerd')
			])
		]);

		// ---- docker0 section
		var d = s.docker0 || {};
		var d0Rows = [
			row('网桥存在', d.present ? badge(true, '是', '') : badge(false, '', '否(netifd 未创建)')),
			row('链路状态', d.up ? (d.carrier !== false
				? badge(true, 'UP(有载波)', '')
				: E('span', { style: 'color:#c8a020' }, 'UP · 无载波(空闲,无容器接入)'))
				: badge(false, '', 'DOWN / 无 IP')),
			row('IPv4 地址', d.addr ? E('code', {}, d.addr) : E('span', { style: 'color:#c0504d' }, '无(缺少 172.17.0.1/16)')),
			row('挂载的 veth 数', String(d.veths != null ? d.veths : '—'))
		];
		var d0Table = E('table', { 'class': 'table cbi-section-table' }, d0Rows);

		var fixBtn = E('button', {
			'class': 'btn cbi-button cbi-button-apply',
			style: 'margin-top:8px',
			click: function() { self.fixDocker0(); }
		}, '修复 docker0(补 IP + 拉起链路)');

		// fill the form once backend answers
		this.loadConfig();

		return E('div', { 'class': 'mortdocker cbi-map' }, [ E('style', {}, COMPACT_CSS),
			E('h2', {}, 'Docker 配置'),

			globalSection,

			E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, 'dockerd 服务'),
				daemonTable
			]),

			E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, 'docker0 默认桥'),
				E('p', { style: 'opacity:.75;margin-top:0' },
					'25.12 下 docker0 由 netifd 创建,曾出现"桥在但 IP/veth 全丢"导致默认 bridge 网络容器全挂的问题。此处可快速查看与修复。'),
				d0Table,
				fixBtn
			])
		]);
	},

	loadConfig: function() {
		var self = this;
		callConfigGet().then(function(cfg) {
			cfg = cfg || {};
			self.cfgOriginal = cfg;
			callNetHealth().then(function(res) {
				res = res || {};
				rebuildBipOptions(document.getElementById('md-bip-select'), res.networks || [], cfg.bip || '');
			}).catch(function() {
				rebuildBipOptions(document.getElementById('md-bip-select'), [], cfg.bip || '');
			});
			var setV = function(id, val) { var el = document.getElementById(id); if (el) el.value = val || ''; };
			setV('md-dataroot', cfg.data_root);

			var sel = document.getElementById('md-loglevel');
			if (sel) sel.value = cfg.log_level || 'warn';
			var sel2 = document.getElementById('md-storage');
			if (sel2) sel2.value = cfg.storage_driver || '';
			fillList('md-dns-list', cfg.dns || [], '192.168.31.158');
			fillList('md-mirrors-list', cfg.registry_mirrors || [], 'https://hub-mirror.c.163.com');
			fillList('md-hosts-list', cfg.hosts || [], 'unix:///var/run/docker.sock');
			var cb1 = document.getElementById('md-iptables');
			var cb2 = document.getElementById('md-ip6tables');
			if (cb1) cb1.checked = !!cfg.iptables;
			if (cb2) cb2.checked = !!cfg.ip6tables;
		}).catch(function(e) { notify('读取配置失败: ' + e, 'danger'); });
	},

	collectConfig: function() {
		var g = function(id) { var el = document.getElementById(id); return el ? el.value.trim() : ''; };
		return {
			data_root: g('md-dataroot'),
			bip: (function() {
				var sel = document.getElementById('md-bip-select');
				if (sel) {
					if (sel.value === '__custom__') return g('md-bip');
					return sel.value;
				}
				return g('md-bip');
			})(),
			log_level: g('md-loglevel'),
			storage_driver: g('md-storage'),
			dns: collectList('md-dns-list'),
			registry_mirrors: collectList('md-mirrors-list'),
			hosts: collectList('md-hosts-list'),
			iptables: document.getElementById('md-iptables').checked,
			ip6tables: document.getElementById('md-ip6tables').checked
		};
	},

	saveConfig: function(andRestart) {
		var self = this;
		var cfg = this.collectConfig();
		var orig = this.cfgOriginal || {};
		var dataRootChanged = (cfg.data_root != (orig.data_root || '')) && !!orig.data_root;

		var warn = [];
		if (dataRootChanged)
			warn.push('⚠ 数据目录将从 ' + orig.data_root + ' 改为 ' + cfg.data_root + '。不会自动迁移数据:必须先停 dockerd,把旧目录整体 mv 到新路径再启动,否则 dockerd 会看到空目录、所有容器/镜像"消失"。');
		if (andRestart)
			warn.push('保存后会立即重启 dockerd:所有容器短暂停止(unless-stopped 会自动拉起)。');

		var doSave = function() {
			callConfigSet(cfg).then(function(res) {
				res = res || {};
				if (!res.ok) {
					notify('保存失败: ' + (res.error || res.output || ''), 'danger');
					return;
				}
				if (andRestart) {
					notify('已保存,正在重启 dockerd…', 'info');
					callDockerd('restart').then(function(r2) {
						r2 = r2 || {};
						notify(r2.ok ? 'dockerd 已重启' : ('重启可能失败: ' + (r2.output || r2.error || '')), r2.ok ? 'info' : 'danger');
						setTimeout(function() { window.location.reload(); }, 2000);
					});
				} else {
					notify('已保存(需重启 dockerd 生效)', 'info');
					self.loadConfig();
				}
			}).catch(function(e) { notify(String(e), 'danger'); });
		};

		if (warn.length) {
			ui.showModal('确认保存', [
				E('div', {}, warn.map(function(w) { return E('p', { style: 'color:#c8a020' }, w); })),
				E('div', { 'class': 'right' }, [
					E('button', { 'class': 'btn', click: ui.hideModal }, '取消'),
					E('button', {
						'class': 'btn cbi-button cbi-button-apply',
						style: 'margin-left:8px',
						click: function() { ui.hideModal(); doSave(); }
					}, '确认')
				])
			]);
		} else {
			doSave();
		}
	},

	browseDir: function(startPath) {
		var self = this;
		var pathBox = E('input', {
			type: 'text', 'class': 'cbi-input-text',
			style: 'width:100%;font-family:monospace;margin-bottom:8px'
		});
		var listBox = E('div', {
			style: 'border:1px solid rgba(128,128,128,.35);border-radius:4px;max-height:340px;overflow:auto;min-width:420px;margin-bottom:8px'
		});
		var cur = (startPath && startPath.charAt(0) === '/') ? startPath.replace(/\/+$/, '') || '/' : '/';

		function joinPath(base, name) {
			return (base === '/' ? '' : base) + '/' + name;
		}
		function render(path) {
			cur = path;
			pathBox.value = path;
			while (listBox.firstChild) listBox.removeChild(listBox.firstChild);
			fs.list(path).then(function(entries) {
				if (path !== '/') {
					listBox.appendChild(E('div', {
						'class': 'md-dir up',
						click: function() { render(path.replace(/\/[^/]*$/, '') || '/'); }
					}, '⬅ ..'));
				}
				var dirs = (entries || []).filter(function(e) { return e.type === 'directory'; });
				dirs.sort(function(a, b) { return a.name < b.name ? -1 : (a.name > b.name ? 1 : 0); });
				if (dirs.length === 0 && path === '/') {
					listBox.appendChild(E('div', { 'class': 'md-dir', style: 'opacity:.6' }, '(空目录)'));
				}
				dirs.forEach(function(d) {
					listBox.appendChild(E('div', {
						'class': 'md-dir',
						click: function() { render(joinPath(path, d.name)); }
					}, '📁 ' + d.name));
				});
			}).catch(function(e) {
				listBox.appendChild(E('div', { 'class': 'md-dir md-warn' }, '读取失败: ' + e));
			});
		}

		pathBox.addEventListener('keydown', function(ev) {
			if (ev.key === 'Enter') {
				var p = pathBox.value.trim();
				if (p.charAt(0) === '/') render(p.replace(/\/+$/, '') || '/');
			}
		});

		ui.showModal('选择数据目录', [
			pathBox,
			listBox,
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'btn', click: ui.hideModal }, '取消'),
				E('button', {
					'class': 'btn cbi-button cbi-button-apply',
					style: 'margin-left:8px',
					click: function() {
						ui.hideModal();
						var el = document.getElementById('md-dataroot');
						if (el) el.value = cur;
					}
				}, '选择此目录')
			])
		]);
		render(cur);
	},

	toggleAutoStart: function() {
		var s = this.status || {};
		var target = !s.auto_start;
		callAutoStart(target).then(function(res) {
			res = res || {};
			if (res.ok) {
				notify(res.auto_start ? '已启用开机自启' : '已关闭开机自启', 'info');
				window.location.reload();
			} else {
				notify('切换失败: ' + (res.output || 'unknown error'), 'danger');
			}
		}).catch(function(e) { notify(String(e), 'danger'); });
	},

	fixDocker0: function() {
		var self = this;
		ui.showModal('修复 docker0', [
			E('p', {}, '将执行:若 docker0 缺少 172.17.0.1/16 则补回;将 docker0 拉起。已有 veth/容器不动。'),
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'btn', click: ui.hideModal }, '取消'),
				E('button', {
					'class': 'btn cbi-button cbi-button-apply',
					style: 'margin-left:8px',
					click: function() {
						ui.hideModal();
						callFix().then(function(res) {
							res = res || {};
							var text;
							if (res.error) {
								text = '失败: ' + res.error;
							} else {
								var b = res.before || {}, a = res.after || {};
								text = '步骤:\n' + (res.steps || []).join('\n') +
									'\n\n修复前: addr=' + (b.addr || '无') + ' up=' + b.up +
									'\n修复后: addr=' + (a.addr || '无') + ' up=' + a.up + ' veth=' + a.veths;
								notify(res.ok ? 'docker0 已修复' : 'docker0 修复结果异常,见详情', res.ok ? 'info' : 'warning');
							}
							ui.showModal('修复结果', [
								E('pre', {
									style: 'white-space:pre-wrap;background:#111;color:#d4d4d4;padding:12px;border-radius:4px;font-size:12px;max-height:50vh;overflow:auto'
								}, [ text ]),
								E('div', { 'class': 'right' }, [
									E('button', {
										'class': 'btn',
										click: function() { ui.hideModal(); window.location.reload(); }
									}, '关闭并刷新')
								])
							]);
						}).catch(function(e) { notify(String(e), 'danger'); });
					}
				}, '确认修复')
			])
		]);
	}
});
