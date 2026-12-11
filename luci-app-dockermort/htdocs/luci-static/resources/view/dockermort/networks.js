'use strict';
'require view';
'require rpc';
'require ui';

var callNetHealth = rpc.declare({ object: 'dockermort', method: 'networks_health', expect: {} });
var callNetCreate = rpc.declare({ object: 'dockermort', method: 'network_create', params: [ 'name', 'driver', 'subnet', 'gateway', 'internal', 'parent' ], expect: {} });
var callNetRemove = rpc.declare({ object: 'dockermort', method: 'network_remove', params: [ 'name' ], expect: {} });

function notify(msg, level) {
	ui.addNotification(null, E('p', {}, msg), level || 'info');
}

var INFO = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 10.5v5M12 7.5h.01"/></svg>';
var TRASH = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 7h16M9 7V5h6v2M6 7l1 13h10l1-13"/></svg>';
function icon(svg) {
	var t = document.createElement('span');
	t.innerHTML = svg;
	return t.firstChild;
}

function ipToInt(ip) {
	var m = String(ip).match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
	if (!m) return -1;
	var n = 0;
	for (var i = 1; i <= 4; i++) {
		var o = parseInt(m[i], 10);
		if (o > 255) return -1;
		n = n * 256 + o;
	}
	return n;
}
function cidrInfo(cidr) {
	var m = String(cidr).match(/^(\d{1,3}(\.\d{1,3}){3})\/(\d{1,2})$/);
	if (!m) return null;
	var bits = parseInt(m[3], 10);
	if (bits > 32) return null;
	var base = ipToInt(m[1]);
	if (base < 0) return null;
	var size = Math.pow(2, 32 - bits);
	var start = base - (base % size);
	return { start: start, end: start + size - 1, bits: bits };
}
function rangesOverlap(a, b) { return a.start <= b.end && b.start <= a.end; }

function neighborSubnet(used, baseBits) {
	// 在 172.16.0.0/12 内找第一个空闲 /16
	for (var i = 16; i <= 31; i++) {
		var cand = '172.' + i + '.0.0/16';
		var r = cidrInfo(cand);
		var busy = used.some(function(u) { return rangesOverlap(r, u); });
		if (!busy) return cand;
	}
	return null;
}

return view.extend({

	// 自研页面没有 CBI 表单，隐藏 LuCI 通用的「保存/应用/重置」底栏
	addFooter: function() { return E([]); },

	nets: [],

	refresh: function() {
		var self = this;
		return callNetHealth().then(function(res) {
			var tbody = document.getElementById('dm-net-rows');
			if (!tbody) return;
			while (tbody.firstChild) tbody.removeChild(tbody.firstChild);
			if (res && res.error) { notify('网络列表获取失败: ' + res.error, 'danger'); return; }
			self.nets = (res && res.networks) || [];
			self.renderBanner();
			self.renderRows();
		}).catch(function(e) { notify('网络列表获取失败: ' + e, 'danger'); });
	},

	renderBanner: function() {
		var bar = document.getElementById('dm-docker0-banner');
		if (!bar) return;
		var d0 = null;
		for (var i = 0; i < this.nets.length; i++)
			if (this.nets[i].name === 'bridge') d0 = this.nets[i];
		while (bar.firstChild) bar.removeChild(bar.firstChild);
		if (!d0) {
			bar.appendChild(E('span', {}, '⚠ 未检测到 docker0（netifd 未创建默认桥），默认 bridge 网络不可用。'));
			bar.appendChild(E('a', { href: L.url('admin/services/dockermort/config') }, '去配置页修复 →'));
			bar.style.display = 'flex';
			return;
		}
		if (d0.carrier === false) {
			bar.appendChild(E('span', {}, '⚠ docker0 空桥：网桥存在但无载波（没有容器接入），属空桥正常状态；默认 bridge 网络可能随时失效。'));
			bar.appendChild(E('a', { href: L.url('admin/services/dockermort/config') }, '去配置页查看 →'));
			bar.style.display = 'flex';
			return;
		}
		bar.style.display = 'none';
	},

	renderRows: function() {
		var self = this;
		var tbody = document.getElementById('dm-net-rows');
		if (!tbody) return;

		if (!this.nets.length) {
			tbody.appendChild(E('tr', {}, [ E('td', { colspan: 6, 'class': 'dm-dim', style: 'text-align:center;padding:24px' }, '没有网络') ]));
			return;
		}

		this.nets.forEach(function(n) {
			var isSys = (n.name === 'bridge' || n.name === 'host' || n.name === 'none');
			var tr = E('tr', {}, [
				E('td', {}, [
					E('input', {
						'class': 'dm-chk', type: 'checkbox', disabled: isSys ? 'disabled' : null,
						'data-name': n.name,
						'aria-label': '选择 ' + n.name
					})
				]),
				E('td', {}, [
					E('div', {}, [
						E('span', { style: 'font-weight:650' }, n.name),
						isSys ? E('span', { 'class': 'dm-pill dm-pill-warn', style: 'margin-left:6px;font-size:9px' }, '系统') : E('span'),
						n.internal ? E('span', { 'class': 'dm-pill dm-pill-off', style: 'margin-left:6px;font-size:9px' }, 'internal') : E('span')
					]),
					E('div', { 'class': 'dm-sub' }, (n.driver || '') + (n.bridge ? ' · ' + n.bridge : ''))
				]),
				E('td', { 'class': 'dm-mono' }, n.subnet || '—'),
				E('td', { 'class': 'dm-mono dm-dim' }, n.gateway || '—'),
				E('td', {}, (n.containers_list && n.containers_list.length)
					? n.containers_list.map(function(cn) {
						return E('a', { 'class': 'dm-chip', href: L.url('admin/services/dockermort/container', cn) }, cn);
					})
					: E('span', { 'class': 'dm-dim' }, '—')),
				E('td', { style: 'white-space:nowrap' }, [
					isSys
						? E('span', { 'class': 'dm-dim', title: '系统网络不可删除' }, '—')
						: E('button', {
							'class': 'dm-iconbtn dm-danger', title: '删除网络',
							click: function() { self.removeNet(n); }
						}, icon(TRASH))
				])
			]);
			tbody.appendChild(tr);
		});
	},

	selectedNames: function() {
		var boxes = document.querySelectorAll('#dm-net-rows input[data-name]:checked');
		var out = [];
		boxes.forEach(function(b) { out.push(b.getAttribute('data-name')); });
		return out;
	},

	removeNet: function(net) {
		var self = this;
		var used = (net.containers_list && net.containers_list.length) || 0;
		if (used > 0) {
			ui.showModal('无法删除 ' + net.name, [
				E('p', {}, '该网络仍被 ' + used + ' 个容器使用：' + net.containers_list.join(', ') + '。先停止并移走这些容器。'),
				E('div', { 'class': 'right' }, [ E('button', { 'class': 'btn', click: ui.hideModal }, '知道了') ])
			]);
			return;
		}
		ui.showModal('删除网络 ' + net.name, [
			E('p', {}, '确认删除网络 ' + E('code', {}, net.name) + '？该操作不可恢复。'),
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'btn', click: ui.hideModal }, '取消'),
				E('button', { 'class': 'btn cbi-button cbi-button-negative', style: 'margin-left:8px', click: function() {
					ui.hideModal();
					callNetRemove(net.name).then(function(res) {
						res = res || {};
						if (res.ok) { notify('已删除 ' + net.name, 'info'); self.refresh(); }
						else notify('删除失败: ' + (res.error || res.output || ''), 'danger');
					}).catch(function(e) { notify(String(e), 'danger'); });
				} }, '删除')
			])
		]);
	},

	createNet: function() {
		var self = this;
		var used = this.nets.map(function(n) { return n.subnet; }).filter(Boolean).map(cidrInfo).filter(Boolean);
		var suggested = neighborSubnet(used, 16);

		var fName = E('input', { 'class': 'dm-inp', style: 'width:100%', placeholder: '例如 media-net' });
		var fDriver = E('select', { 'class': 'dm-inp', style: 'width:100%' }, [
			E('option', { value: 'bridge' }, 'bridge（默认）'),
			E('option', { value: 'macvlan' }, 'macvlan')
		]);
		var fSubnet = E('input', { 'class': 'dm-inp', style: 'width:100%', placeholder: suggested ? ('留空自动：' + suggested) : '172.30.0.0/16' });
		var fGateway = E('input', { 'class': 'dm-inp', style: 'width:100%', placeholder: '留空自动（子网第一个地址）' });
		var fParent = E('input', { 'class': 'dm-inp', style: 'width:100%;display:none', placeholder: 'macvlan 父接口，如 br-lan' });
		var fInternal = E('input', { type: 'checkbox' });
		var errBox = E('div', { style: 'font-size:11px;color:var(--dm-bad);min-height:16px;margin-top:4px' });
		var createBtn = E('button', { 'class': 'btn cbi-button cbi-button-apply', style: 'margin-left:8px' }, '创建');
		var usedHint = E('div', { 'class': 'dm-sub', style: 'margin-top:6px;line-height:1.7' }, [
			E('span', {}, '已占用：'),
			E('span', {}, this.nets.filter(function(n){ return n.subnet; }).map(function(n) { return n.name + ' ' + n.subnet; }).join('，') || '（无）')
		]);

		function validate() {
			var name = fName.value.trim();
			var subnet = fSubnet.value.trim();
			var gateway = fGateway.value.trim();
			var err = '';
			if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/.test(name))
				err = '名称需以字母或数字开头，只含字母/数字/_-.，最长 63';
			else if (self.nets.some(function(n) { return n.name === name; }))
				err = '网络 ' + name + ' 已存在';
			else if (subnet) {
				var r = cidrInfo(subnet);
				if (!r) err = '子网格式不对，例如 172.30.0.0/16';
				else {
					for (var i = 0; i < used.length; i++) {
						if (rangesOverlap(r, used[i])) { err = '与已有网络重叠'; break; }
					}
					if (!err && gateway) {
						var gv = ipToInt(gateway);
						if (gv < 0) err = '网关 IP 不合法';
						else if (gv < r.start || gv > r.end) err = '网关必须在子网内';
					}
				}
			}
			errBox.textContent = err;
			createBtn.disabled = !!err || !name;
			return !err && !!name;
		}

		fDriver.addEventListener('change', function() {
			fParent.style.display = fDriver.value === 'macvlan' ? '' : 'none';
		});
		[fName, fSubnet, fGateway].forEach(function(el) { el.addEventListener('input', validate); });

		createBtn.addEventListener('click', function() {
			if (!validate()) return;
			ui.hideModal();
			notify('正在创建网络…', 'info');
			callNetCreate(fName.value.trim(), fDriver.value, fSubnet.value.trim(), fGateway.value.trim(), fInternal.checked, fDriver.value === 'macvlan' ? fParent.value.trim() : '').then(function(res) {
				res = res || {};
				if (res.ok) {
					notify('已创建网络 ' + res.name + '（' + res.subnet + '）', 'info');
					self.refresh();
				} else {
					ui.showModal('创建失败', [
						E('pre', { style: 'white-space:pre-wrap;max-height:50vh;overflow:auto;background:#111;color:#d4d4d4;padding:12px;border-radius:4px;font-size:12px' }, [ res.error || res.output || '(无输出)' ]),
						E('div', { 'class': 'right' }, [ E('button', { 'class': 'btn', click: ui.hideModal }, '关闭') ])
					]);
				}
			}).catch(function(e) { notify(String(e), 'danger'); });
		});

		ui.showModal('新建网络', [
			E('div', { style: 'display:grid;gap:8px;min-width:420px' }, [
				E('label', { style: 'font-size:11px;color:var(--dm-mut)' }, '名称 *'),
				fName,
				E('label', { style: 'font-size:11px;color:var(--dm-mut)' }, '驱动'),
				fDriver,
				fParent,
				E('label', { style: 'font-size:11px;color:var(--dm-mut)' }, '子网（留空自动分配，避开已占用网段）'),
				fSubnet,
				usedHint,
				E('label', { style: 'font-size:11px;color:var(--dm-mut)' }, '网关（留空自动）'),
				fGateway,
				E('label', { style: 'display:flex;align-items:center;gap:8px;font-size:12px' }, [ fInternal, '内部网络（不上外网）' ]),
				errBox
			]),
			E('div', { 'class': 'right', style: 'margin-top:12px' }, [
				E('button', { 'class': 'btn', click: ui.hideModal }, '取消'),
				createBtn
			])
		]);
		setTimeout(validate, 0);
	},

	render: function() {
		var self = this;
		this.refresh();

		return E('div', { 'class': 'dockermort' }, [
			E('link', { 'rel': 'stylesheet', 'href': L.resource('dockermort/dockermort.css') + '?v=20261204d' }),
			E('h2', { style: 'margin:0.4em 0 0.5em;font-size:18px' }, '网络'),

			E('div', { 'class': 'dm-callout', id: 'dm-docker0-banner', style: 'display:none' }),

			E('div', { 'class': 'dm-panel' }, [
				E('div', { 'class': 'dm-panel-h' }, [
					E('span', { 'class': 't' }, '网络'),
					E('span', { style: 'display:flex;gap:8px' }, [
						E('button', { 'class': 'dm-btn', click: function() { self.refresh(); } }, '刷新'),
						E('button', { 'class': 'dm-btn dm-btn-pri', click: function() { self.createNet(); } }, '+ 新建网络')
					])
				]),
				E('div', { 'class': 'dm-tablewrap' }, [
					E('table', { 'class': 'dm-table' }, [
						E('thead', {}, E('tr', {}, [
							E('th', { style: 'width:34px' }, ''),
							E('th', {}, '网络'),
							E('th', {}, '子网'),
							E('th', {}, '网关'),
							E('th', {}, '使用中'),
							E('th', { style: 'width:60px' }, '操作')
						])),
						E('tbody', { id: 'dm-net-rows' })
					])
				]),
				E('div', { 'class': 'dm-batchbar', id: 'dm-net-batchbar' }, [
					E('button', { 'class': 'dm-btn dm-btn-danger', id: 'dm-net-batchdel', click: function() {
						var names = self.selectedNames();
						if (!names.length) { notify('先勾选要删除的网络', 'warning'); return; }
						names.forEach(function(n) {
							var net = null;
							for (var i = 0; i < self.nets.length; i++) if (self.nets[i].name === n) net = self.nets[i];
							if (net) self.removeNet(net);
						});
					} }, '删除选中'),
					E('span', { 'class': 'dm-hint' }, '删除前会校验无容器占用 · 系统网络（bridge/host/none）不可勾选')
				])
			])
		]);
	}
});
