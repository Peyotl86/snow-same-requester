// ==UserScript==
// @name         ServiceNow – same-requester tickets (My Work)
// @namespace    https://github.com/Peyotl86/snow-same-requester
// @version      1.5.3
// @description  Groups a dashboard list widget by requester, adds a "Requested by" column and a one-click expand button showing that requester's other open INC / WOT / SCTASK, coloured by "my groups" vs "other groups".
// @author       Peyotl86
// @match        https://*.service-now.com/*pa_dashboard.do*
// @grant        none
// @run-at       document-idle
// @updateURL    https://raw.githubusercontent.com/Peyotl86/snow-same-requester/main/snow-same-requester.user.js
// @downloadURL  https://raw.githubusercontent.com/Peyotl86/snow-same-requester/main/snow-same-requester.user.js
// ==/UserScript==

// [A] INSTANCE: the @match line above decides where the script runs.
//     The default covers every https://<name>.service-now.com instance – no change needed.
//     Only change it if your instance uses a custom domain, e.g.
//     // @match        https://servicenow.example.com/*pa_dashboard.do*
//     Keep the /*pa_dashboard.do* part (no "$" – Tampermonkey doesn't match it reliably). Don't put other comment lines inside the
//     ==UserScript== block – Tampermonkey only accepts "// @key value" lines there.

(function (win, doc) {
  'use strict';
  if (win.__snowSameUser) return;
  win.__snowSameUser = true;
  // the dashboard itself is the inner frame ($pa_dashboard.do); the outer Next Experience shell has nothing to do
  if (!/pa_dashboard\.do$/.test(win.location.pathname)) return;
  console.info('[same-user] loaded on', win.location.pathname);

  // ╔══════════════════════════════════════════════════════════════════════╗
  // ║  [B] CONFIGURATION – everything you may need to change is in here.   ║
  // ║      See README.md, section "Configuration", for how to find values. ║
  // ╚══════════════════════════════════════════════════════════════════════╝
  const CONFIG = {
    // [B1] Dashboard sys_id(s) the script may run on. Empty [] = every dashboard
    //      that contains a widget titled WIDGET_TITLE.
    //      Example: ['0123456789abcdef0123456789abcdef']
    DASHBOARD_IDS: [],

    // [B2] Exact title of the list widget to enhance (as shown in its header).
    WIDGET_TITLE: 'My Work',

    // [B3] Which field holds the customer / requester on each ticket table.
    //      Only these tables get an expand button and are searched for "other tickets".
    //      Dot-walking is allowed (sc_task -> its RITM's "Requested for").
    USER_FIELD: {
      incident: 'caller_id',                  // INC  – Caller
      wm_task:  'u_contact',                  // WOT  – custom "Contact" field (instance-specific!)
      sc_task:  'request_item.requested_for', // SCTASK – RITM "Requested for"
    },

    // [B4] Extra tables that only get a "Requested by" value (no button, not searched).
    DISPLAY_ONLY_FIELD: {
      sn_customerservice_case: 'contact',     // CS – Contact
    },

    // [B5] The added column: header text, and the field name of the column it goes after.
    //      Falls back to "after Number" if that column isn't in the list.
    COLUMN_TITLE: 'Requested by',
    COLUMN_AFTER: 'company',

    // [B6] Requesters that are system / technical contacts – never get a button.
    EXCLUDE_USER_NAMES: ['Event Management'],

    // [B7] Max. tickets fetched per table per requester.
    MAX_PER_TYPE: 50,

    // [B8] Colours.
    COLORS: {
      myGroups:    '#1f7a3a', myGroupsBg:    '#e6f4ea',
      otherGroups: '#c26a00', otherGroupsBg: '#fff3e0',
      group:       '#2e6fd6',
    },
  };
  // ── end of configuration – nothing below needs changing for normal use ──

  // Optional personal overrides, stored in the browser (survive script updates).
  // Set from the browser console on your ServiceNow page, e.g.:
  //   localStorage.setItem('snowSameRequester.config', JSON.stringify({ DASHBOARD_IDS: ['<sys_id>'] }))
  // Remove with: localStorage.removeItem('snowSameRequester.config')
  try {
    const o = JSON.parse(win.localStorage.getItem('snowSameRequester.config') || '{}');
    for (const [k, v] of Object.entries(o)) {
      if (!(k in CONFIG)) continue;
      CONFIG[k] = (v && typeof v === 'object' && !Array.isArray(v)) ? { ...CONFIG[k], ...v } : v;
    }
  } catch (e) { console.warn('[same-user] ignoring invalid snowSameRequester.config', e); }

  const { WIDGET_TITLE, USER_FIELD, COLUMN_TITLE, COLUMN_AFTER, EXCLUDE_USER_NAMES, MAX_PER_TYPE } = CONFIG;
  const DISPLAY_FIELD = { ...USER_FIELD, ...CONFIG.DISPLAY_ONLY_FIELD };
  const C = CONFIG.COLORS;
  const NAV = win.location.origin + '/now/nav/ui/classic/params/target/';

  const cache = { rowInfo: {}, userTickets: {} };
  let ctxPromise = null; // { me, groups:Set }

  const api = async (path) => {
    const r = await fetch(path, {
      headers: { Accept: 'application/json', 'X-UserToken': win.g_ck || '' },
      credentials: 'same-origin',
    });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return (await r.json()).result || [];
  };
  const val = (f) => (f && typeof f === 'object' ? f.value : f) || '';
  const disp = (f) => (f && typeof f === 'object' ? f.display_value : f) || '';
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // Who am I and which assignment groups am I in
  function myContext() {
    if (!ctxPromise) {
      ctxPromise = (async () => {
        let me = win.g_user?.userID || '';
        if (!me) me = val((await api('/api/now/table/sys_user?sysparm_query=sys_id=javascript:gs.getUserID()&sysparm_fields=sys_id&sysparm_limit=1'))[0]?.sys_id);
        const mem = await api(`/api/now/table/sys_user_grmember?sysparm_query=user=${me}&sysparm_fields=group&sysparm_limit=500`);
        return { me, groups: new Set(mem.map((m) => val(m.group))) };
      })();
    }
    return ctxPromise;
  }

  // Resolve sys_id -> { cls, user, userName } for a batch of rows
  async function resolveRows(ids) {
    const todo = ids.filter((id) => !(id in cache.rowInfo));
    if (!todo.length) return;
    const tasks = await api(`/api/now/table/task?sysparm_query=sys_idIN${todo.join(',')}&sysparm_fields=sys_id,sys_class_name&sysparm_limit=${todo.length}`);
    const byCls = {};
    tasks.forEach((t) => (byCls[t.sys_class_name] = byCls[t.sys_class_name] || []).push(t.sys_id));
    todo.forEach((id) => (cache.rowInfo[id] = null));
    for (const [cls, list] of Object.entries(byCls)) {
      const f = DISPLAY_FIELD[cls];
      if (!f) continue;
      const recs = await api(`/api/now/table/${cls}?sysparm_query=sys_idIN${list.join(',')}&sysparm_fields=sys_id,${f}&sysparm_display_value=all&sysparm_limit=${list.length}`);
      recs.forEach((r) => {
        const u = val(r[f]);
        if (u) cache.rowInfo[val(r.sys_id)] = { cls, user: u, userName: disp(r[f]) };
      });
    }
  }

  // All open INC / WOT / SCTASK of one user, tagged mine / team / other (cached promise)
  function userTickets(user) {
    if (!cache.userTickets[user]) {
      cache.userTickets[user] = (async () => {
        const ctx = await myContext();
        const out = [];
        for (const [cls, f] of Object.entries(USER_FIELD)) {
          const recs = await api(`/api/now/table/${cls}?sysparm_query=${f}=${user}^active=true^ORDERBYDESCsys_updated_on&sysparm_fields=sys_id,number,short_description,state,assignment_group,assigned_to,sys_updated_on&sysparm_display_value=all&sysparm_limit=${MAX_PER_TYPE}`);
          recs.forEach((r) => {
            const groupId = val(r.assignment_group);
            const assigneeId = val(r.assigned_to);
            out.push({
              cls, id: val(r.sys_id), number: disp(r.number), sd: disp(r.short_description), state: disp(r.state),
              group: disp(r.assignment_group), assignee: disp(r.assigned_to), updated: disp(r.sys_updated_on),
              mine: assigneeId === ctx.me,
              team: ctx.groups.has(groupId) || assigneeId === ctx.me,
            });
          });
        }
        return out;
      })();
    }
    return cache.userTickets[user];
  }

  function injectCss() {
    if (doc.getElementById('su-css')) return;
    const s = doc.createElement('style');
    s.id = 'su-css';
    s.textContent = `
      .su-btn{display:inline-flex;align-items:center;gap:4px;border:1px solid #9aa7b8;background:#fff;color:#333;border-radius:10px;padding:0 7px;font-size:11px;line-height:18px;cursor:pointer;white-space:nowrap}
      .su-btn:hover{background:#f0f3f7}
      .su-btn.su-open{border-color:#333}
      .su-btn.su-zero{border-color:#ccc;color:#aaa;cursor:default}
      .su-btn.su-load{border-color:#ccc;color:#aaa}
      .su-n{display:inline-block;min-width:14px;text-align:center;border-radius:7px;padding:0 4px;font-weight:600;color:#fff}
      .su-n.team{background:${C.myGroups}}
      .su-n.other{background:${C.otherGroups}}
      tr.su-detail>td{background:#f7f8fa;padding:6px 10px 10px 40px!important;border-left:3px solid #555;text-align:left!important}
      tr.su-detail .su-head, table.su-t th, table.su-t td{text-align:left!important;vertical-align:top}
      .su-head{font-size:12px;color:#444;margin-bottom:4px}
      .su-legend{margin-left:12px;font-size:11px;color:#666}
      .su-legend i{display:inline-block;width:10px;height:10px;border-radius:2px;margin:0 3px 0 8px;vertical-align:-1px}
      table.su-t{border-collapse:collapse;width:100%;font-size:12px}
      table.su-t th{color:#666;font-weight:600;padding:2px 8px;border-bottom:1px solid #dde}
      table.su-t td{padding:3px 8px;border-bottom:1px solid #e6e8ec}
      table.su-t tr.team td{background:${C.myGroupsBg}}
      table.su-t tr.team td:first-child{border-left:4px solid ${C.myGroups}}
      table.su-t tr.other td{background:${C.otherGroupsBg}}
      table.su-t tr.other td:first-child{border-left:4px solid ${C.otherGroups}}
      tr.su-grouped>td:first-child{box-shadow:inset 4px 0 0 ${C.group}}
      tr.su-gfirst>td{border-top:2px solid ${C.group}!important}
      tr.su-gmember>td{border-top:1px dashed #c9d6ea!important}
      tr.su-glast>td{border-bottom:2px solid ${C.group}!important}
      .su-cnt{display:inline-block;background:${C.group};color:#fff;border-radius:8px;padding:0 6px;font-size:10px;margin-left:4px;white-space:nowrap}
      .su-same{color:#999;font-size:11px}
      .su-mine{display:inline-block;background:${C.myGroups};color:#fff;border-radius:8px;padding:0 6px;font-size:10px;margin-left:4px}`;
    doc.head.appendChild(s);
  }

  function renderDetail(tr, info, others) {
    const cols = tr.children.length;
    const d = doc.createElement('tr');
    d.className = 'su-detail';
    const sorted = [...others.filter((t) => t.team), ...others.filter((t) => !t.team)];
    const rows = sorted.map((t) => `
      <tr class="${t.team ? 'team' : 'other'}">
      <td><a href="${NAV}${t.cls}.do%3Fsys_id%3D${t.id}" target="_top">${esc(t.number)}</a></td>
      <td>${esc(t.sd)}</td><td>${esc(t.state)}</td><td>${esc(t.group || '—')}</td>
      <td>${esc(t.assignee || '—')}${t.mine ? '<span class="su-mine">mine</span>' : ''}</td>
      <td>${esc(t.updated)}</td></tr>`).join('');
    d.innerHTML = `<td colspan="${cols}">
      <div class="su-head">Other open tickets of <b>${esc(info.userName)}</b> not in My Work (INC / WOT / SCTASK)
        <span class="su-legend"><i style="background:${C.myGroups}"></i>my groups<i style="background:${C.otherGroups}"></i>other groups</span></div>
      <table class="su-t"><thead><tr><th>Number</th><th>Short description</th><th>State</th><th>Group</th><th>Assigned to</th><th>Updated</th></tr></thead>
      <tbody>${rows}</tbody></table></td>`;
    tr.after(d);
    return d;
  }

  function btnLabel(open, team, other) {
    return (open ? '▾' : '▸') +
      (team ? ` <span class="su-n team" title="in my groups">${team}</span>` : '') +
      (other ? ` <span class="su-n other" title="in other groups">${other}</span>` : '');
  }

  // Adds the "Requested by" header once; returns the column index for the new cells (-1 if not possible)
  function ensureHeader(tbl) {
    const hr = tbl.querySelector(':scope > thead > tr');
    if (!hr) return -1;
    let th = hr.querySelector(':scope > th.su-col');
    if (!th) {
      const after = hr.querySelector(`:scope > th[name="${COLUMN_AFTER}"]`) || hr.querySelector(':scope > th[name="number"]');
      if (!after) return -1;
      th = doc.createElement('th');
      th.className = after.className + ' su-col';
      th.innerHTML = `<span class="text-align-left" style="padding:0 6px">${COLUMN_TITLE}</span>`;
      after.after(th);
    }
    return [...hr.children].indexOf(th);
  }

  async function processTable(tbl) {
    const rows = [...tbl.querySelectorAll('tr.list_row[sys_id]')].filter((r) => !r.dataset.su);
    if (!rows.length) return;
    rows.forEach((r) => (r.dataset.su = '1'));
    injectCss();
    const colIdx = ensureHeader(tbl);

    // placeholder cells right away so the columns stay aligned while loading
    const nameCells = new Map();
    if (colIdx > 0) rows.forEach((tr) => {
      const td = doc.createElement('td');
      td.className = 'vt su-col';
      td.textContent = '…';
      const ref = tr.children[colIdx];
      ref ? tr.insertBefore(td, ref) : tr.appendChild(td);
      nameCells.set(tr, td);
    });

    const ids = rows.map((r) => r.getAttribute('sys_id'));
    try { await resolveRows(ids); } catch (e) { console.warn('[same-user]', e); nameCells.forEach((td) => (td.textContent = '')); return; }

    // Group rows by requester: same-user rows are moved directly under the first one
    const groups = new Map();
    for (const tr of rows) {
      const id = tr.getAttribute('sys_id');
      const info = cache.rowInfo[id];
      const key = info ? info.user : 'row:' + id;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(tr);
    }
    // tickets already visible in My Work – never repeated in the expanded panel
    const listIds = new Set([...tbl.querySelectorAll('tr.list_row[sys_id]')].map((r) => r.getAttribute('sys_id')));

    for (const g of groups.values()) {
      for (let i = 1; i < g.length; i++) g[i - 1].after(g[i]);
      const first = g[0];
      const last = g[g.length - 1];
      const info = cache.rowInfo[first.getAttribute('sys_id')];

      g.forEach((tr, i) => {
        const nameTd = nameCells.get(tr);
        if (g.length > 1) tr.classList.add('su-grouped', i === 0 ? 'su-gfirst' : 'su-gmember', ...(i === g.length - 1 ? ['su-glast'] : []));
        if (!nameTd) return;
        if (!info) nameTd.textContent = '';
        else if (i === 0) nameTd.innerHTML = esc(info.userName) + (g.length > 1 ? ` <span class="su-cnt">${g.length}× in My Work</span>` : '');
        else nameTd.innerHTML = '<span class="su-same">↳ same requester</span>';
      });

      const cell = first.querySelector('td');
      if (!info || !cell || !USER_FIELD[info.cls] || EXCLUDE_USER_NAMES.includes(info.userName)) continue;

      const btn = doc.createElement('span');
      btn.className = 'su-btn su-load';
      btn.textContent = '…';
      btn.title = 'Other open tickets of ' + info.userName;
      cell.appendChild(btn);
      const tr = last; // expanded panel opens below the whole group

      userTickets(info.user).then((all) => {
        const others = all.filter((t) => !listIds.has(t.id));
        if (!others.length) {
          btn.className = 'su-btn su-zero';
          btn.textContent = '0';
          btn.title = info.userName + ' has no other open INC / WOT / SCTASK outside My Work';
          return;
        }
        const team = others.filter((t) => t.team).length;
        const other = others.length - team;
        btn.className = 'su-btn';
        btn.innerHTML = btnLabel(false, team, other);
        btn.title = `${info.userName}: ${team} in my groups, ${other} in other groups`;
        let detail = null;
        btn.addEventListener('click', (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          if (detail) { detail.remove(); detail = null; btn.classList.remove('su-open'); btn.innerHTML = btnLabel(false, team, other); }
          else { detail = renderDetail(tr, info, others); btn.classList.add('su-open'); btn.innerHTML = btnLabel(true, team, other); }
        });
      }).catch((e) => { btn.textContent = '!'; btn.title = String(e); });
    }
  }

  // Only list tables inside the dashboard widget titled WIDGET_TITLE
  function scan() {
    // checked on every scan, because the dashboard picker can switch dashboards without a page reload
    const dash = new URLSearchParams(win.location.search).get('sysparm_dashboard');
    if (CONFIG.DASHBOARD_IDS.length && !CONFIG.DASHBOARD_IDS.includes(dash)) return;
    doc.querySelectorAll('.grid-stack-item').forEach((w) => {
      const title = w.querySelector('.grid-widget-header-title .title-content, .grid-widget-header-title');
      if (!title || title.textContent.trim() !== WIDGET_TITLE) return;
      w.querySelectorAll('table[glide_table]').forEach(processTable);
    });
  }

  let timer = null;
  new MutationObserver(() => { clearTimeout(timer); timer = setTimeout(scan, 400); })
    .observe(doc.body, { childList: true, subtree: true });
  scan();
})(window, document);
