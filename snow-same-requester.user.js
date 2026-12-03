// ==UserScript==
// @name         ServiceNow – same-requester tickets (My Work)
// @namespace    https://github.com/Peyotl86/snow-same-requester
// @version      1.7.2
// @description  Groups a dashboard list widget by requester, adds a "Requested by" column and a one-click expand button showing that requester's other open INC / WOT / SCTASK in your assignment groups.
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

    // [B5b] Columns kept on ONE line (cut with "…", full text on hover): field name -> max width in px.
    //       Use {} to leave all columns as ServiceNow shows them.
    ONE_LINE_COLUMNS: { company: 170 },

    // [B5c] Follow-up tickets of the same requester, and the expanded list, are indented
    //       by this many px from the Number column. 0 = no extra indent.
    GROUP_INDENT_PX: 18,

    // [B6] Requesters that are system / technical contacts – never get a button.
    EXCLUDE_USER_NAMES: ['Event Management'],

    // [B6b] Also show the requester's tickets that sit in groups you are NOT a member of.
    //       false = only tickets in your own assignment groups are counted and shown.
    SHOW_OTHER_GROUPS: false,

    // [B7] Max. tickets fetched per table per requester.
    MAX_PER_TYPE: 50,

    // [B8] Colours.
    COLORS: {
      myGroups:    '#6b3fa0', myGroupsBg:    '#f4effb', // tickets in your groups (assigned to a colleague / unassigned) + button
      otherGroups: '#4a5d78', otherGroupsBg: '#eef1f6', // only used when SHOW_OTHER_GROUPS is true
      mine:        '#1f7a3a',                           // "mine" tag (assigned to you)
      unassigned:  '#c26a00',                           // "Unassigned" text
      group:       '#2e6fd6',                           // button + expanded-panel accent
      groupBg:     '#f3f7fd',                           // light background of rows with the same requester
      groupAccent: '#9dbbe8',                           // thin left line of those rows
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
  const TYPE = { incident: 'INC', wm_task: 'WOT', sc_task: 'SCTASK' };
  // "2026-11-23 10:08:25" (UTC, as the API returns it) -> "10 d"
  const age = (utc) => {
    const t = Date.parse(String(utc).replace(' ', 'T') + 'Z');
    if (!utc || isNaN(t)) return '';
    const d = Math.floor((Date.now() - t) / 864e5);
    return d < 1 ? 'today' : d + ' d';
  };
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
          const recs = await api(`/api/now/table/${cls}?sysparm_query=${f}=${user}^active=true^ORDERBYDESCsys_updated_on&sysparm_fields=sys_id,number,short_description,state,assignment_group,assigned_to,sys_updated_on,opened_at&sysparm_display_value=all&sysparm_limit=${MAX_PER_TYPE}`);
          recs.forEach((r) => {
            const groupId = val(r.assignment_group);
            const assigneeId = val(r.assigned_to);
            out.push({
              cls, id: val(r.sys_id), number: disp(r.number), sd: disp(r.short_description), state: disp(r.state),
              group: disp(r.assignment_group), assignee: disp(r.assigned_to), updated: disp(r.sys_updated_on),
              opened: disp(r.opened_at), age: age(val(r.opened_at)),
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
      .su-btn{display:inline-flex;align-items:center;gap:3px;margin-top:3px;border:1px solid ${C.myGroups};background:${C.myGroupsBg};color:${C.myGroups};border-radius:10px;padding:0 8px;font-size:11px;line-height:18px;cursor:pointer;white-space:nowrap;font-weight:600}
      .su-btn:hover{filter:brightness(.96)}
      .su-btn.su-open{background:${C.myGroups};color:#fff}
      .su-btn.su-load{border-color:#ccc;color:#aaa;font-weight:400;cursor:default}
      .su-btn .su-sub{font-weight:400;opacity:.85}
      .su-name{display:block}
      td.su-1line > *{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      td.su-1line{white-space:nowrap}
      tr.su-detail>td{background:#f7f8fa;padding:8px 12px 12px 40px!important;border-left:3px solid ${C.myGroups};text-align:left!important}
      tr.su-detail .su-head, table.su-t th, table.su-t td{text-align:left!important;vertical-align:top}
      .su-head{font-size:12px;color:#444;margin-bottom:6px}
      table.su-t{border-collapse:collapse;width:100%;font-size:12px;background:#fff}
      table.su-t th{color:#666;font-weight:600;padding:3px 8px;border-bottom:1px solid #dde}
      table.su-t td{padding:4px 8px;border-bottom:1px solid #eceef2}
      table.su-t tr.su-sec td{font-weight:600;font-size:11px;text-transform:uppercase;letter-spacing:.03em;padding:5px 8px}
      table.su-t tr.su-sec.team td{background:${C.myGroupsBg};color:${C.myGroups};border-left:4px solid ${C.myGroups}}
      table.su-t tr.su-sec.other td{background:${C.otherGroupsBg};color:${C.otherGroups};border-left:4px solid ${C.otherGroups}}
      table.su-t tr.team td:first-child{border-left:4px solid ${C.myGroups}}
      table.su-t tr.other td:first-child{border-left:4px solid ${C.otherGroups}}
      .su-type{display:inline-block;min-width:44px;text-align:center;border:1px solid #c5ccd6;border-radius:4px;padding:0 4px;font-size:10px;color:#555;background:#f7f8fa}
      .su-unas{color:${C.unassigned};font-weight:600}
      .su-age{color:#666;white-space:nowrap}
      tr.su-grouped>td{background-color:${C.groupBg}!important}
      tr.su-grouped>td:first-child{box-shadow:inset 3px 0 0 ${C.groupAccent}}
      tr.su-gchild>td.su-indent{padding-left:calc(var(--su-pad, 8px) + ${CONFIG.GROUP_INDENT_PX}px)!important}
      .su-same{color:#999}
      .su-mine{display:inline-block;background:${C.mine};color:#fff;border-radius:8px;padding:0 6px;font-size:10px;margin-left:4px}`;
    doc.head.appendChild(s);
  }

  function renderDetail(tr, info, others) {
    const cols = tr.children.length;
    const d = doc.createElement('tr');
    d.className = 'su-detail';
    const row = (t) => `
      <tr class="${t.team ? 'team' : 'other'}">
      <td><span class="su-type">${esc(TYPE[t.cls] || t.cls)}</span></td>
      <td><a href="${NAV}${t.cls}.do%3Fsys_id%3D${t.id}" target="_top">${esc(t.number)}</a></td>
      <td>${esc(t.sd)}</td><td>${esc(t.state)}</td><td>${esc(t.group || '—')}</td>
      <td>${t.assignee ? esc(t.assignee) + (t.mine ? '<span class="su-mine">mine</span>' : '') : '<span class="su-unas">Unassigned</span>'}</td>
      <td class="su-age" title="Opened ${esc(t.opened)} · Updated ${esc(t.updated)}">${esc(t.age)}</td></tr>`;
    const section = (cls, title, list) => !list.length ? '' :
      `<tr class="su-sec ${cls}"><td colspan="7">${title} (${list.length})</td></tr>` + list.map(row).join('');
    const team = others.filter((t) => t.team);
    const rest = others.filter((t) => !t.team);
    // with only "my groups" tickets there's nothing to separate -> no section headers
    const body = rest.length ? section('team', 'In my groups', team) + section('other', 'Other groups', rest) : team.map(row).join('');
    d.innerHTML = `<td colspan="${cols}">
      <div class="su-head">Other open tickets of <b>${esc(info.userName)}</b> <span style="color:#888">${CONFIG.SHOW_OTHER_GROUPS ? '(not in My Work)' : 'in your groups (not in My Work)'}</span></div>
      <table class="su-t"><thead><tr><th>Type</th><th>Number</th><th>Short description</th><th>State</th><th>Group</th><th>Assigned to</th><th>Age</th></tr></thead>
      <tbody>${body}</tbody></table></td>`;
    tr.after(d);
    // line the panel up with the indented follow-up tickets: Number column + GROUP_INDENT_PX
    const hdr = [...(tr.closest('table')?.querySelector(':scope > thead > tr')?.children || [])];
    const numTd = tr.children[hdr.findIndex((th) => th.getAttribute('name') === 'number')];
    if (numTd) {
      const left = numTd.offsetLeft + parseFloat(getComputedStyle(numTd).paddingLeft || '8') + CONFIG.GROUP_INDENT_PX;
      d.firstElementChild.style.setProperty('padding-left', Math.round(left) + 'px', 'important');
    }
    return d;
  }

  // "▸ 3 more · 1 in other group"
  function btnLabel(open, total, other) {
    return `${open ? '▾' : '▸'} ${total} more` +
      (other ? ` <span class="su-sub">· ${other} in other group${other > 1 ? 's' : ''}</span>` : '');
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

    // [B5b] keep selected columns on one line
    const hdr = [...(tbl.querySelector(':scope > thead > tr')?.children || [])];
    const numIdx = hdr.findIndex((th) => th.getAttribute('name') === 'number');
    const oneLine = Object.entries(CONFIG.ONE_LINE_COLUMNS || {})
      .map(([name, px]) => [hdr.findIndex((th) => th.getAttribute('name') === name), px]).filter(([i]) => i >= 0);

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
    rows.forEach((tr) => oneLine.forEach(([i, px]) => {
      const td = tr.children[i];
      if (!td) return;
      td.classList.add('su-1line');
      td.title = td.textContent.trim();
      [...td.children].forEach((c) => (c.style.maxWidth = px + 'px'));
    }));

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
        if (g.length > 1) tr.classList.add('su-grouped');
        if (i > 0) {
          tr.classList.add('su-gchild');
          const numTd = numIdx >= 0 && tr.children[numIdx];
          if (numTd) {
            numTd.style.setProperty('--su-pad', getComputedStyle(numTd).paddingLeft);
            numTd.classList.add('su-indent');
          }
        }
        if (!nameTd) return;
        if (!info) nameTd.textContent = '';
        else if (i === 0) nameTd.innerHTML = `<span class="su-name">${esc(info.userName)}</span>`;
        else nameTd.innerHTML = `<span class="su-name su-same" title="Same requester as the row above">${esc(info.userName)}</span>`;
      });

      const cell = nameCells.get(first) || first.querySelector('td');
      if (!info || !cell || !USER_FIELD[info.cls] || EXCLUDE_USER_NAMES.includes(info.userName)) continue;

      const btn = doc.createElement('span');
      btn.className = 'su-btn su-load';
      btn.textContent = '…';
      cell.appendChild(btn);
      const tr = last; // expanded panel opens below the whole group

      userTickets(info.user).then((all) => {
        const others = all.filter((t) => !listIds.has(t.id) && (CONFIG.SHOW_OTHER_GROUPS || t.team));
        if (!others.length) { btn.remove(); return; } // nothing else open -> no button at all
        const other = others.filter((t) => !t.team).length;
        btn.className = 'su-btn';
        btn.innerHTML = btnLabel(false, others.length, other);
        btn.title = `Other open tickets of ${info.userName}:\n` +
          others.map((t) => `${t.number}  ·  ${t.group || '—'}  ·  ${t.assignee || 'Unassigned'}`).join('\n');
        let detail = null;
        btn.addEventListener('click', (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          if (detail) { detail.remove(); detail = null; btn.classList.remove('su-open'); btn.innerHTML = btnLabel(false, others.length, other); }
          else { detail = renderDetail(tr, info, others); btn.classList.add('su-open'); btn.innerHTML = btnLabel(true, others.length, other); }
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
