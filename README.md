# ServiceNow – same-requester tickets (My Work)

A Tampermonkey userscript for **ServiceNow classic dashboards**. It improves one list widget (by default **"My Work"**) so you can see, in one click, whether the person behind a ticket has opened **other tickets** that could be handled together.

Service desks often assign several tickets from the same customer user to different people or groups. With this script you can spot that right away and coordinate, instead of contacting the same person three times.

## What it does

In the configured list widget:

| Feature | Description |
|---|---|
| **"Requested by" column** | Adds a column with the customer user of every row. The field depends on the ticket type (INC → Caller, WOT → Contact, SCTASK → RITM "Requested for", CS → Contact). |
| **Grouping** | Rows with the same requester are moved next to each other and share a light background with a thin blue line on the left. Follow-up tickets are slightly **indented** in the Number column and repeat the name in grey. |
| **Expand button** | A purple `▸ N more` under the requester's name, shown only when that person has other open INC / WOT / SCTASK **in your assignment groups** (assigned to a colleague or unassigned). Hover it for a quick list; click it to see those tickets right below the row(s). |
| **Expanded panel** | Each ticket shows a type tag (INC / WOT / SCTASK), link, state, group, assignee (🟧 **Unassigned** stands out in orange) and age since opening (hover for exact dates). Tickets in groups you're not a member of are ignored, unless you turn on `SHOW_OTHER_GROUPS`; then they appear in a separate grey *Other groups* section and the label reads `▸ 3 more · 1 in other group`. |
| **Compact rows** | The Account column stays on one line, cut with "…" (full name on hover). |
| **No double entries** | Tickets that are already visible in the widget are never repeated in the expanded panel. |

The script only **reads** data through the ServiceNow Table API, using your existing browser session. It can see exactly what your own account can see, and it never writes anything.

---

## Prerequisites

1. **Browser:** Google Chrome or Microsoft Edge (Firefox works too with Tampermonkey).
2. **Tampermonkey** extension: <https://www.tampermonkey.net/>
3. **User scripts allowed** in the browser (required since Chrome/Edge Manifest V3):
   - Open `chrome://extensions` (or `edge://extensions`) → **Tampermonkey → Details** → turn on **Allow User Scripts**.
   - On older browser versions, turn on **Developer mode** (top right of the extensions page) instead.
4. **ServiceNow:**
   - The dashboard is a **classic** dashboard (`$pa_dashboard.do`), not a Platform Analytics / Next Experience dashboard.
   - The widget is a **list report** (e.g. on the `task` table) and its title matches `WIDGET_TITLE` in the config (default `My Work`).
   - Your account can **read** `incident`, `wm_task`, `sc_task`, `sc_req_item`, `sys_user` and `sys_user_grmember`, and can use the REST Table API (normal for ITIL/agent users).
5. Check your **company policy** on browser extensions / user scripts before using it on a work machine.

## Installation

**Option A: one click (gets updates from this repo)**

1. Open the raw script: <https://raw.githubusercontent.com/Peyotl86/snow-same-requester/main/snow-same-requester.user.js>
2. Tampermonkey shows its install page → click **Install**.
3. Edit the config if needed (see below) → reload your dashboard.

> ⚠️ If you edit the `CONFIG` block in the script **and** later let Tampermonkey update it, your edits are overwritten. Use [personal settings](#personal-settings-without-editing-the-script-recommended) instead, which survive updates. Or disable updates for this script: Tampermonkey Dashboard → the script → **Settings** → uncheck **Check for updates**.

**Option B: manual**

1. Download `snow-same-requester.user.js`.
2. Tampermonkey icon → **Dashboard** → **Utilities** → **Import from file**, pick the file → **Install**.
   *(or: Tampermonkey icon → **Create a new script…** → replace everything with the file contents → `Ctrl/Cmd + S`)*
3. Reload your dashboard.

**Check it works:** the widget should get a **Requested by** column, and requesters with other open tickets get a `▸ N more` button under their name.

### Updating

The script carries `@updateURL` / `@downloadURL` pointing at this repo, so Tampermonkey picks up new versions on its own (by default once a day). To update right away: Tampermonkey icon → **Dashboard** → **Installed Userscripts** → click the date in the *Last updated* column of this script, or open the raw script link above and click **Update**.

> GitHub caches raw files for a few minutes. If Tampermonkey still offers the old version right after a release, wait ~5 minutes or install from the commit-specific link shown on the commit page.

Settings you stored in [personal settings](#personal-settings-without-editing-the-script-recommended) are kept across updates; edits made directly in the script are not.

---

## Configuration

To edit: Tampermonkey icon → **Dashboard** → click the script name. Everything you might need to change is marked in the script:

| Marker | Where | What |
|---|---|---|
| **[A]** | `@match` line in the header (explained in the comment right below the header) | Your ServiceNow instance – the default works for any `*.service-now.com` instance |
| **[B1]–[B8]** | `CONFIG` block at the top of the code | All other settings |

Nothing below the `end of configuration` line needs changing for normal use. Save with `Ctrl/Cmd + S` and reload the dashboard.

### Personal settings without editing the script (recommended)

Any `[B…]` setting can also be stored in your browser for your ServiceNow instance. These values override the script's defaults and are **kept when the script updates**.

1. Open your ServiceNow dashboard, press `F12` → **Console**.
2. Run, for example:

   ```js
   localStorage.setItem('snowSameRequester.config', JSON.stringify({
     DASHBOARD_IDS: ['0123456789abcdef0123456789abcdef'],
     EXCLUDE_USER_NAMES: ['Event Management', 'Integration User'],
   }))
   ```

3. Reload the dashboard.

Objects (`USER_FIELD`, `DISPLAY_ONLY_FIELD`, `COLORS`) are merged key by key, so `{ COLORS: { otherGroups: '#b00020' } }` changes only that colour. To go back to the defaults, run `localStorage.removeItem('snowSameRequester.config')`.

### [A] Instance – `@match`

```js
// @match        https://*.service-now.com/*pa_dashboard.do*
```

The default works for every `*.service-now.com` instance. To limit it to yours, write e.g. `https://yourcompany.service-now.com/*pa_dashboard.do*`. If your instance uses a custom domain, put that domain here. Keep `/*pa_dashboard.do*` at the end, and don't use a `$` in the pattern (Tampermonkey doesn't match it reliably).

> ⚠️ Don't add comment lines inside the `// ==UserScript==` … `// ==/UserScript==` block. Tampermonkey only accepts `// @key value` lines there, and anything else can stop it from reading `@match`, so the script silently never runs.

### [B1] `DASHBOARD_IDS` – which dashboards

```js
DASHBOARD_IDS: [],                                     // any dashboard with the widget
DASHBOARD_IDS: ['0123456789abcdef0123456789abcdef'],   // only this one
```

**How to find a dashboard ID:** open the dashboard and look at the browser address bar. The ID is the 32-character value after `sysparm_dashboard=` (in the Next Experience shell it appears as `sysparm_dashboard%3D…`).

### [B2] `WIDGET_TITLE` – which widget

The exact title shown in the widget header, e.g. `'My Work'`. Case and spaces must match.

### [B3] `USER_FIELD` – where the requester is stored

```js
USER_FIELD: {
  incident: 'caller_id',
  wm_task:  'u_contact',
  sc_task:  'request_item.requested_for',
},
```

- The **key** is the table name; the **value** is the field holding the customer user. Dot-walking (`a.b`) is allowed.
- Only these tables get an expand button and are searched for "other tickets". Add a line to include another table, e.g. `sc_req_item: 'requested_for'`.
- ⚠️ `u_contact` on `wm_task` is a **custom field** and may not exist on your instance.

**How to find a table or field name:**
- Table name: open a record and look at the URL (`incident.do?…` → `incident`), or right-click the form header → *Configure → Table*.
- Field name: right-click the field label on the form → *Show – '<field_name>'* (or hover the label with *Show field names* enabled for admins). In a list, right-click the column header → *Configure → List Layout*, which shows field names.

### [B4] `DISPLAY_ONLY_FIELD` – show requester, but no button

Tables that should only get a value in the **Requested by** column, e.g. cases: `sn_customerservice_case: 'contact'`.

### [B5] `COLUMN_TITLE` / `COLUMN_AFTER` – the added column

- `COLUMN_TITLE`: header text (default `Requested by`).
- `COLUMN_AFTER`: **field name** of the column the new one is inserted after (default `company` = "Account"). If that column isn't in the list, the column goes after **Number**.

### [B5b] `ONE_LINE_COLUMNS` – compact columns

Columns kept on one line and cut with "…": field name → max width in px. Default `{ company: 170 }` (Account). Use `{}` to turn this off.

### [B5c] `GROUP_INDENT_PX`

How far (in px) follow-up tickets of the same requester, and the expanded list below a requester, are indented from the Number column. Default `18`; `0` turns the extra indent off.

### [B6] `EXCLUDE_USER_NAMES` – ignore technical contacts

Display names that never get a button, e.g. monitoring or integration users: `['Event Management', 'Integration User']`.

### [B6b] `SHOW_OTHER_GROUPS`

`false` (default): only tickets in assignment groups you're a member of are counted and shown. `true`: tickets in all other groups are added in a separate *Other groups* section.

### [B7] `MAX_PER_TYPE`

Maximum tickets fetched per table per requester (default `50`).

### [B8] `COLORS`

Hex colours: `myGroups` / `myGroupsBg` (purple, button and tickets in your groups), `otherGroups` / `otherGroupsBg` (grey-blue, only with `SHOW_OTHER_GROUPS`), `unassigned` (orange text), `mine` (green tag), and `groupBg` / `groupAccent` (background and left line of grouped rows).

---

## Limitations

- Works only on **classic** `$pa_dashboard.do` dashboards. A ServiceNow upgrade or a switch to Platform Analytics dashboards can change the page structure and break the script.
- Grouping works **within the current page** of the widget. If the list is paginated, rows on different pages aren't grouped together.
- "My groups" = all groups your user is a member of (`sys_user_grmember`). If you're in many groups, the panel can still list a lot of tickets.
- Not an official ServiceNow customization. For a team-wide or long-term solution, consider a server-side alternative (a common "customer user" field on `task` plus a related list or report).

## Troubleshooting

| Symptom | Check |
|---|---|
| Nothing appears | Tampermonkey enabled? **Allow User Scripts** on? Script enabled in the Tampermonkey dashboard? Does `@match` cover your URL? Does the widget title match `WIDGET_TITLE` exactly? Is the dashboard ID in `DASHBOARD_IDS` (or the list empty)? |
| Column appears, buttons show `!` | Hover the `!` to see the error. Usually `HTTP 403`: your account isn't allowed to read that table or use the REST API. |
| Some rows have no requester | That ticket type isn't in `USER_FIELD` / `DISPLAY_ONLY_FIELD`, or the field name is wrong for your instance. |
| Browser console | `F12` → Console, filter for `[same-user]`. You should see `[same-user] loaded on /$pa_dashboard.do`; if not, Tampermonkey isn't injecting the script (check `@match`, **Allow User Scripts**, script enabled). |

## Changelog

| Version | Changes |
|---|---|
| 1.7.2 | The expanded list is indented the same way, lined up with the follow-up tickets. |
| 1.7.1 | Follow-up tickets of the same requester are indented in the Number column (`GROUP_INDENT_PX`, default 18 px). |
| 1.7.0 | Only tickets in your own assignment groups are counted and shown (new `SHOW_OTHER_GROUPS`, default `false`); button and panel in purple instead of green (green kept for the `mine` tag); ticket count after the requester's name removed. |
| 1.6.1 | Lighter grouping: same-requester rows share a soft background and thin left line instead of a framed block; `· N tickets` after the name, name repeated in grey on the following rows. New colours `groupBg`, `groupAccent`. |
| 1.6.0 | Button moved under the requester's name and hidden when there's nothing else open; readable label (`▸ 3 more · 1 in other group`) with a hover list; Account kept on one line (`ONE_LINE_COLUMNS`); expanded panel split into *In my groups* / *Other groups* sections with type tag, age and orange *Unassigned*. |
| 1.5.3 | `@updateURL` / `@downloadURL` added. |
| 1.5.2 | `@match` without `$` so Tampermonkey injects into the dashboard frame; `[same-user] loaded` console message. |
| 1.5.1 | Comment moved out of the metadata block (it stopped Tampermonkey from reading `@match`). |
| 1.5.0 | Personal settings via `localStorage`, kept across updates. |
| 1.4.0 | First public version: grouping by requester, *Requested by* column, expand button with *my groups* / *other groups*. |
