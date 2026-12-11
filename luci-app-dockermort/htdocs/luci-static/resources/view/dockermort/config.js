'use strict';
'require view';
'require rpc';
'require ui';
'require fs';

var callStatus    = rpc.declare({ object: 'dockermort', method: 'status',         expect: {} });
var callFix       = rpc.declare({ object: 'dockermort', method: 'docker0_fix',    expect: {} });
var callAutoStart = rpc.declare({ object: 'dockermort', method: 'set_auto_start', params: [ 'enabled' ], expect: {} });
var callConfigGet = rpc.declare({ object: 'dockermort', method: 'config_get',     expect: {} });
var callConfigSet = rpc.declare({ object: 'dockermort', method: 'config_set',     params: [ 'cfg' ],     expect: {} });
var callDockerd   = rpc.declare({ object: 'dockermort', method: 'dockerd_action', params: [ 'action' ],  expect: {} });
var callNetHealth = rpc.declare({ object: 'dockermort', method: 'networks_health', expect: {} });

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

function addDynRow(containerId, value, placeholder) {
	var c = document.getElementById(containerId);
	var rowEl = E('div', { style: 'display:flex;gap:6px;margin-bottom:4px' }, [
		E('input', {
			type: 'text', 'class': 'dm-inp',
			style: 'width:100%',
			placeholder: placeholder || '',
			value: value || ''
		}),
		E('button', {
			'class': 'dm-btn dm-btn-danger',
			style: 'padding:0 12px',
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

function listField(label, hint, containerId, placeholder, addLabel) {
	return E('div', { 'class': 'dm-formrow' }, [
		E('div', { 'class': 'dm-flabel' }, [ label, hint ? E('small', {}, hint) : E('span') ]),
		E('div', {}, [
			E('div', { id: containerId }),
			E('button', {
				'class': 'dm-btn dm-addbtn', style: 'margin-top:4px',
				click: function() { addDynRow(containerId, '', placeholder); }
			}, '+ ' + (addLabel || '添加'))
		])
	]);
}

return view.extend({

	// 自研页面没有 CBI 表单，隐藏 LuCI 通用的「保存/应用/重置」底栏
	addFooter: function() { return E([]); },

	status: null,
	cfgOriginal: null,

	load: function() {
		return callStatus();
	},

	render: function(status) {
		var self = this;
		this.status = status || {};
		var s = this.status;

		// ---- docker0 状态（侧栏）
		var d0 = s.docker0 || {};
		var d0ok = !!(d0.present && d0.up && d0.addr);
		var linkNode = d0.up
				? (d0.carrier !== false
					? E('span', { class: 'dm-pill dm-pill-ok' }, [ E('i'), 'UP · 有载波' ])
					: E('span', { class: 'dm-pill dm-pill-warn' }, [ E('i'), 'UP · 无载波(空闲)' ]))
				: E('span', { class: 'dm-pill dm-pill-red' }, [ E('i'), 'DOWN / 无 IP' ]);
		var d0StatusRows = [
			kvRow('网桥存在', d0.present
				? E('span', { class: 'dm-pill dm-pill-ok' }, [ E('i'), '是' ])
				: E('span', { class: 'dm-pill dm-pill-red' }, [ E('i'), '否（netifd 未创建）' ])),
			kvRow('链路状态', linkNode)
		];
		d0StatusRows.push(kvRow('IPv4 地址', d0.addr ? E('code', {}, d0.addr) : E('span', { style: 'color:var(--dm-bad)' }, '无')));
		d0StatusRows.push(kvRow('挂载 veth', String(d0.veths != null ? d0.veths : '—')));

		var d0FixArea = d0ok
			? E('div', { style: 'margin-top:10px;color:var(--dm-ok);font-size:11px' }, '✓ docker0 状态正常，无需修复（空桥无载波属正常）')
			: E('button', {
				'class': 'dm-btn dm-btn-pri', style: 'margin-top:10px',
				click: function() { self.fixDocker0(); }
			}, '修复 docker0（补 IP + 拉起链路）');

		// ---- bip 警告（与侧栏同源，字段上方就近提示）
		var docker0Warn = null;
		if (!d0ok) {
			var d0state = !d0.present ? '不存在' : (d0.up ? '存在但未配置地址' : '存在但 DOWN');
			docker0Warn = E('div', { 'class': 'dm-warn-text' },
				'⚠ 未检测到可用的 docker0（' + d0state + '），使用默认 bridge 的容器会异常，可到右侧修复。');
		}

		// ---------- 全局配置表单 ----------
		var fDataRoot = E('input', { 'class': 'dm-inp', id: 'md-dataroot', placeholder: '/opt/docker/', style: 'flex:1' });
		var fDataRootBrowse = E('button', {
			'class': 'dm-btn',
			click: function() { self.browseDir(fDataRoot.value); }
		}, '浏览…');

		var fBipSelect = E('select', { 'class': 'dm-inp', id: 'md-bip-select', style: 'width:100%' });
		var fBip = E('input', { 'class': 'dm-inp', id: 'md-bip', placeholder: '172.17.0.1/16', style: 'display:none;margin-top:4px' });
		fBipSelect.addEventListener('change', function() {
			fBip.style.display = fBipSelect.value === '__custom__' ? 'block' : 'none';
		});

		var fLog = E('select', { 'class': 'dm-inp', id: 'md-loglevel', style: 'width:100%' }, [
			E('option', { value: 'debug' }, 'debug'),
			E('option', { value: 'info' }, 'info'),
			E('option', { value: 'warn', selected: 'selected' }, 'warn'),
			E('option', { value: 'error' }, 'error'),
			E('option', { value: 'fatal' }, 'fatal')
		]);

		var fStorage = E('select', { 'class': 'dm-inp', id: 'md-storage', style: 'width:100%' }, [
			E('option', { value: '' }, '(默认 overlay2)'),
			E('option', { value: 'overlay2' }, 'overlay2'),
			E('option', { value: 'fuse-overlayfs' }, 'fuse-overlayfs'),
			E('option', { value: 'vfs' }, 'vfs'),
			E('option', { value: 'btrfs' }, 'btrfs'),
			E('option', { value: 'zfs' }, 'zfs')
		]);

		var fIpt = E('input', { type: 'checkbox', id: 'md-iptables', 'class': 'dm-chk' });
		var fIpt6 = E('input', { type: 'checkbox', id: 'md-ip6tables', 'class': 'dm-chk' });

		var formPanel = E('div', { 'class': 'dm-panel' }, [
			E('div', { 'class': 'dm-panel-h' }, [ E('span', { 'class': 't' }, [ '全局配置', E('small', {}, '对应 /etc/config/dockerd，保存后可选重启生效') ]) ]),
			E('div', { 'class': 'dm-panel-b' }, [
				E('div', { 'class': 'dm-formrow' }, [
					E('div', { 'class': 'dm-flabel' }, [ '数据目录', E('small', {}, '改了不会自动迁移数据') ]),
					E('div', {}, [
						E('div', { style: 'display:flex;gap:6px' }, [ fDataRoot, fDataRootBrowse ]),
						E('div', { 'class': 'dm-warn-text' }, '⚠ 需先停 dockerd 把旧目录整体 mv 到新路径再启动，否则容器/镜像会“消失”。')
					])
				]),
				E('div', { 'class': 'dm-formrow' }, [
					E('div', { 'class': 'dm-flabel' }, [ '默认网桥 bip', E('small', {}, '已自动排除被占用的网段') ]),
					E('div', {}, [ fBipSelect, fBip,
						E('div', { 'class': 'dm-hint' }, 'docker0 的地址段，默认 172.17.0.1/16；选“不设置”则不写入配置'),
						docker0Warn || E('span')
					])
				]),
				E('div', { 'class': 'dm-formrow' }, [
					E('div', { 'class': 'dm-flabel' }, [ '日志级别' ]),
					E('div', {}, [ fLog ])
				]),
				E('div', { 'class': 'dm-formrow' }, [
					E('div', { 'class': 'dm-flabel' }, [ '存储驱动' ]),
					E('div', {}, [ fStorage ])
				]),
				listField('DNS', '容器内使用的 DNS', 'md-dns-list', '192.168.31.158'),
				listField('Registry 镜像', '每个镜像一个地址，必须 http(s):// 开头；留空 = 直连', 'md-mirrors-list', 'https://hub-mirror.c.163.com', '添加镜像'),
				listField('客户端连接', 'sock 之外一般不用动；tcp://0.0.0.0:2375 等于把控制权交给局域网，慎用', 'md-hosts-list', 'unix:///var/run/docker.sock', '添加地址'),
				E('div', { 'class': 'dm-formrow' }, [
					E('div', { 'class': 'dm-flabel' }, [ '防火墙' ]),
					E('div', { style: 'padding-top:6px' }, [
						E('label', { style: 'margin-right:16px' }, [ fIpt, ' iptables' ]),
						E('label', {}, [ fIpt6, ' ip6tables' ])
					])
				])
			]),
			E('div', { 'class': 'dm-savebar' }, [
				E('button', { 'class': 'dm-btn', click: function() { self.saveConfig(false); } }, '仅保存'),
				E('button', { 'class': 'dm-btn dm-btn-pri', click: function() { self.saveConfig(true); } }, '保存并重启 dockerd')
			])
		]);

		// ---------- 右栏：dockerd 服务 ----------
		var svcPanel = E('div', { 'class': 'dm-panel' }, [
			E('div', { 'class': 'dm-panel-h' }, [ E('span', { 'class': 't' }, 'dockerd 服务') ]),
			E('div', { 'class': 'dm-panel-b' }, [
				kvRow('运行状态', s.running
					? E('span', {}, [ E('span', { 'class': 'dm-dot', style: 'margin-right:6px' }), '运行中' ])
					: E('span', {}, [ E('span', { 'class': 'dm-dot down', style: 'margin-right:6px' }), '已停止' ])),
				kvRow('版本', s.version || '—'),
				kvRow('数据目录', s.data_root || '—'),
				kvRow('开机自启', E('button', {
					'class': 'dm-switch' + (s.auto_start ? ' on' : ''),
					'aria-label': '开机自启',
					click: function() { self.toggleAutoStart(); }
				}))
			])
		]);

		var docker0Panel = E('div', { 'class': 'dm-panel' }, [
			E('div', { 'class': 'dm-panel-h' }, [ E('span', { 'class': 't' }, [ 'docker0 默认桥', E('small', {}, '25.12 · netifd') ]) ]),
			E('div', { 'class': 'dm-panel-b' }, d0StatusRows.concat([ d0FixArea ]))
		]);

		// fill the bip select once backend answers
		this.loadConfig();

		return E('div', { 'class': 'dockermort' }, [
			E('link', { 'rel': 'stylesheet', 'href': L.resource('dockermort/dockermort.css') + '?v=20261204d' }),
			E('h2', { style: 'margin:0.4em 0 0.5em;font-size:18px' }, '配置'),
			E('div', { 'class': 'dm-cols' }, [
				E('div', {}, [ formPanel ]),
				E('div', {}, [ svcPanel, docker0Panel ])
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
			var setV = function(id, val) {
				var el = document.getElementById(id);
				if (el) el.value = val || '';
			};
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
			warn.push('⚠ 数据目录将从 ' + orig.data_root + ' 改为 ' + cfg.data_root + '。不会自动迁移数据：必须先停 dockerd，把旧目录整体 mv 到新路径再启动，否则 dockerd 会看到空目录、所有容器/镜像"消失"。');
		if (andRestart)
			warn.push('保存后会立即重启 dockerd：所有容器短暂停止（unless-stopped 会自动拉起）。');
		var doSave = function() {
			callConfigSet(cfg).then(function(res) {
				res = res || {};
				if (!res.ok) { notify('保存失败: ' + (res.error || res.output || ''), 'danger'); return; }
				if (andRestart) {
					notify('已保存，正在重启 dockerd…', 'info');
					callDockerd('restart').then(function(r2) {
						r2 = r2 || {};
						notify(r2.ok ? 'dockerd 已重启' : ('重启可能失败: ' + (r2.output || r2.error || '')), r2.ok ? 'info' : 'danger');
						setTimeout(function() { window.location.reload(); }, 2000);
					});
				} else {
					notify('已保存（需重启 dockerd 生效）', 'info');
					self.loadConfig();
				}
			}).catch(function(e) { notify('保存失败: ' + e, 'danger'); });
		};

		if (warn.length) {
			ui.showModal('确认保存', [
				E('div', {}, warn.map(function(w) { return E('p', { style: 'color:#b45309' }, w); })),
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
			'class': 'dm-inp',
			style: 'width:100%;font-family:monospace;margin-bottom:8px'
		});
		var listBox = E('div', {
			style: 'border:1px solid var(--dm-line);border-radius:8px;max-height:340px;overflow:auto;min-width:420px;margin-bottom:8px'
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
						'class': 'dm-diritem up',
						click: function() { render(path.replace(/\/[^/]*$/, '') || '/'); }
					}, '⬅ ..'));
				}
				var dirs = (entries || []).filter(function(e) { return e.type === 'directory'; });
				dirs.sort(function(a, b) { return a.name < b.name ? -1 : (a.name > b.name ? 1 : 0); });
				if (dirs.length === 0 && path === '/') {
					listBox.appendChild(E('div', { 'class': 'dm-diritem', style: 'opacity:.6' }, '(空目录)'));
				}
				dirs.forEach(function(d) {
					listBox.appendChild(E('div', {
						'class': 'dm-diritem',
						click: function() { render(joinPath(path, d.name)); }
					}, '📁 ' + d.name));
				});
			}).catch(function(e) {
				listBox.appendChild(E('div', { 'class': 'dm-diritem', style: 'color:var(--dm-bad)' }, '读取失败: ' + e));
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
									style: 'white-space:pre-wrap;background:#111;color:#d4d4d4;padding:12px;border-radius:4px;font-size:11px;max-height:50vh;overflow:auto'
								}, [ text ]),
								E('div', { 'class': 'right' }, [
									E('button', { 'class': 'btn', click: function() { ui.hideModal(); window.location.reload(); } }, '关闭并刷新')
								])
							]);
						}).catch(function(e) { notify(String(e), 'danger'); });
					}
				}, '确认修复')
			])
		]);
	}
});

function kvRow(label, valueNode) {
	return E('div', { 'class': 'dm-kv' }, [ E('span', { 'class': 'k' }, label), E('span', { 'class': 'v' }, [ valueNode ]) ]);
}
