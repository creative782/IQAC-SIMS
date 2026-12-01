"use strict";
const $ = id => document.getElementById(id);
const main = $("main"), dialog = $("dialog"), nav = $("nav");
let state, view = "Files", loginRole = "faculty", accountMode = "login", noticeTimer;
const filters = {query:"", month:"", availability:""};
const escapeHTML = value => String(value ?? "").replace(/[&<>"']/g, char =>
  ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[char]);
const admin = () => state.user.role === "admin";
const today = () => new Date().toLocaleDateString("sv-SE");
const format = value => new Date(value + "T12:00:00").toLocaleDateString("en-IN",{day:"numeric",month:"short",year:"numeric"});
const locationText = file => file.rack ? `Rack ${file.rack} · Row ${file.row}` : "Not assigned";
const missing = file => file.docs.filter(doc => doc.mandatory && (!doc.hard || !doc.soft));
const pill = (label, style="") => `<span class="pill ${style}">${escapeHTML(label)}</span>`;
const status = file => missing(file).length ? pill("Pending","warn") : pill("Complete","good");
const fileById = id => state.files.find(file => file.id === id);
const icons = {
  folder:'<path d="M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  request:'<path d="M13 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V10zM13 3v7h7M8 13h8m-8 4h6"/>',
  reports:'<path d="M4 20v-4m5 4V9m6 11V5m5 15V3"/>',
  activity:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  location:'<path d="M20 10c0 5-8 11-8 11S4 15 4 10a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="2.5"/>',
  calendar:'<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4m10-4v4M3 10h18"/>',
  user:'<circle cx="12" cy="8" r="4"/><path d="M4 22v-2a5 5 0 0 1 5-5h6a5 5 0 0 1 5 5v2"/>',
  logout:'<path d="M10 4H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h5m5-12 4 4-4 4m-7-4h11"/>',
  search:'<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4 4"/>',
  next:'<path d="m9 6 6 6-6 6"/>'
};
const icon = name => `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]}</svg>`;
const navIcons = {Files:"folder",Requests:"request","My Requests":"request",Reports:"reports",Activity:"activity"};


async function api(path, data) {
  const response = await fetch("/api/" + path, data === undefined ? {} : {
    method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(data)
  });
  const payload = await response.json();
  if (!response.ok) throw Object.assign(new Error(payload.error), {status:response.status});
  return payload;
}
function notice(message) {
  clearTimeout(noticeTimer);
  $("notice").textContent = message;
  noticeTimer = setTimeout(() => {$("notice").textContent = "";}, 4500);
}
function submit(form, operation) {
  form.addEventListener("submit", async event => {
    event.preventDefault();
    const button = event.submitter || form.querySelector("button[type=submit]");
    const errorBox = form.querySelector(".error");
    if (button.disabled) return;
    button.disabled = true;
    errorBox.textContent = "";
    try {
      await operation(Object.fromEntries(new FormData(form)));
    } catch (error) {
      errorBox.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });
}
async function change(data, message, close=true) {
  state = await api("action", data);
  if (close && dialog.open) dialog.close();
  render();
  notice(message);
}
function login() {
  if (dialog.open) dialog.close();
  $("account").hidden = true;
  nav.hidden = true;
  const signingUp = accountMode === "signup";
  const roleName = loginRole === "admin" ? "Admin" : "Faculty";
  main.innerHTML = `<section class="panel login">
    <h1>${signingUp ? "Create account" : "Sign in"}</h1>
    <p>${signingUp
      ? loginRole === "admin" ? "Use your setup code to create the first admin account." : "Use the invite code from your IQAC administrator."
      : "Access the programme file register."}</p>
    <div class="actions" aria-label="Account role">
      ${["faculty","admin"].map(role => `<button type="button" data-role="${role}" class="${loginRole === role ? "primary" : ""}" aria-pressed="${loginRole === role}">${role === "admin" ? "Admin" : "Faculty"}</button>`).join("")}
    </div><br>
    <form id="login-form">
      <label>Email<input required type="email" name="email" maxlength="254" autocomplete="username"></label>
      <label>Password<input required type="password" name="password" maxlength="256" ${signingUp ? 'minlength="12" autocomplete="new-password"' : 'autocomplete="current-password"'}></label>
      ${signingUp ? `<label>${roleName} ${loginRole === "admin" ? "setup" : "invite"} code<input required name="code" type="password" maxlength="256" autocomplete="off"></label>` : ""}
      <div class="error" role="alert"></div>
      <button type="submit" class="primary">${signingUp ? `Create ${roleName.toLowerCase()} account` : `Sign in as ${roleName.toLowerCase()}`}</button>
      <button type="button" id="account-mode" class="link">${signingUp ? "Already have an account? Sign in" : "New here? Create an account"}</button>
    </form>
  </section>`;
  main.querySelectorAll("[data-role]").forEach(button => button.onclick = () => {
    loginRole = button.dataset.role;
    login();
    main.querySelector(`[data-role="${loginRole}"]`).focus();
  });
  $("account-mode").onclick = () => {
    accountMode = signingUp ? "login" : "signup";
    login();
    $("login-form").elements.email.focus();
  };
  submit($("login-form"), async data => {
    await api(accountMode,{...data,role:loginRole});
    state = await api("state");
    accountMode = "login";
    view = "Files";
    render();
  });
}
function render() {
  if (!state) return login();
  $("account").hidden = false;
  $("account").innerHTML = `<div class="account-role" title="${escapeHTML(state.user.email)}">${icon("user")}${admin() ? "Admin" : "Faculty"}</div>
    <button id="sign-out">${icon("logout")}Sign out</button>`;
  $("sign-out").onclick = async () => {
    try { await api("logout",{}); state = undefined; login(); }
    catch (error) { notice(error.message); }
  };
  nav.hidden = false;
  const pages = admin() ? ["Files","Requests","Reports","Activity"] : ["Files","My Requests"];
  nav.innerHTML = pages.map(page => `<button data-view="${page}" ${page === view ? 'aria-current="page"' : ""}>${icon(navIcons[page])}${page}</button>`).join("");
  nav.querySelectorAll("button").forEach(button => button.onclick = async () => {
    view = button.dataset.view;
    try { state = await api("state"); render(); }
    catch (error) { if (error.status === 401) { state = undefined; login(); } else notice(error.message); }
  });
  if (view === "Files") renderFiles();
  else if (view === "Reports") renderReports();
  else if (view === "Activity") renderActivity();
  else renderRequests();
}
function renderFiles() {
  const overdue = admin() ? state.requests.filter(overdueLoan).length : 0;
  const months = [...new Set(state.files.map(file => file.date.slice(0,7)))].sort().reverse();
  const summary = [
    {label:"Registered files", count:state.files.length, filter:"", glyph:"folder"},
    {label:"Location unassigned", count:state.files.filter(file => !file.rack).length, filter:"Unassigned", glyph:"location"},
    {label:"Overdue returns", count:overdue, filter:"Overdue", glyph:"calendar"}
  ];
  main.innerHTML = `<div class="title-row page-heading"><div><h1>Programme files</h1><p>Manage programme records and physical files.</p></div>
    ${admin() ? '<button class="primary" id="register">+ Register programme</button>' : ""}</div>
    ${admin() ? `<div class="stats">${summary.map(({label,count,filter,glyph}) => `<button class="stat" data-filter="${filter}">
      <span class="stat-icon">${icon(glyph)}</span><span>${label}<strong>${count}</strong></span></button>`).join("")}</div>` : ""}
    <section class="panel register" aria-label="File register">
      <div class="filters register-filters">
        <label class="search-field">${icon("search")}<input id="search" type="search" placeholder="Search programme, file ID or location" aria-label="Search files"></label>
        <select id="month" aria-label="Programme month"><option value="">All months</option>${months.map(month => `<option value="${month}">${new Date(month+"-01T12:00:00").toLocaleDateString("en-IN",{month:"long",year:"numeric"})}</option>`).join("")}</select>
        <select id="availability" aria-label="Physical availability"><option value="">All files</option>${["Available","Reserved","Checked out","Unassigned",...(admin() ? ["Overdue"] : [])].map(option => `<option>${option}</option>`).join("")}</select>
      </div>
      <div id="file-list"></div>
    </section>`;
  const inputs = {query:$("search"),month:$("month"),availability:$("availability")};
  for (const [key,input] of Object.entries(inputs)) {
    input.value = filters[key];
    input.oninput = () => {filters[key] = input.value; renderFileRows();};
  }
  main.querySelectorAll("[data-filter]").forEach(button => button.onclick = () => {
    filters.query = filters.month = "";
    filters.availability = button.dataset.filter;
    renderFiles();
  });
  if (admin()) $("register").onclick = () => programmeForm();
  renderFileRows();
}
function renderFileRows() {
  const query = filters.query.trim().toLowerCase();
  const overdueFiles = new Set(state.requests.filter(overdueLoan).map(request => request.file));
  const records = state.files.filter(file => {
    const match = [file.name,file.id,file.batch,locationText(file)].join(" ").toLowerCase().includes(query);
    const filter = filters.availability;
    const available = !filter || (filter === "Unassigned" ? !file.rack : filter === "Overdue" ? overdueFiles.has(file.id) : file.availability === filter);
    return match && file.date.startsWith(filters.month) && available;
  }).sort((a,b) => b.date.localeCompare(a.date));
  $("file-list").innerHTML = records.length ? `<table><thead><tr><th scope="col">Programme</th><th scope="col">Batch</th><th scope="col">File location</th><th scope="col">Documentation</th><th scope="col" colspan="2">Physical file</th></tr></thead>
    <tbody>${records.map(file => `<tr data-record="${file.id}">
    <td class="programme-cell"><button class="link" data-file="${file.id}">${escapeHTML(file.name)}</button>
    <small>${format(file.date)} · <span class="code">${file.id}</span></small></td>
    <td data-label="Batch">${escapeHTML(file.batch)}</td><td data-label="File location">${escapeHTML(locationText(file))}</td>
    <td data-label="Documentation">${status(file)}</td><td data-label="Physical file">${pill(file.availability,file.availability === "Available" ? "good" : "warn")}</td>
    <td class="open-chevron">${icon("next")}</td></tr>`).join("")}</tbody></table>`
    : '<div class="empty">No programme files match this view.</div>';
  $("file-list").querySelectorAll("[data-record]").forEach(row => {
    const open = () => details(fileById(row.dataset.record));
    row.onclick = event => {
      if (!event.target.closest("button")) open();
    };
    row.querySelector("button").onclick = open;
  });
}
function openDialog(title, body) {
  dialog.innerHTML = `<div class="title-row"><h2 id="dialog-title">${escapeHTML(title)}</h2><button type="button" id="close-dialog" aria-label="Close">×</button></div>${body}`;
  $("close-dialog").onclick = () => dialog.close();
  if (!dialog.open) dialog.showModal();
}
function details(file) {
  openDialog(file.name,`<p>${format(file.date)} · ${escapeHTML(file.batch)} · <span class="code">${file.id}</span></p>
    <p>${escapeHTML(locationText(file))} · ${pill(file.availability)} ${status(file)}</p>
    <div class="actions">${admin() ? '<button class="primary" id="edit">Update programme</button><button id="print-file">Print label</button>' :
      '<button id="update-request">Request an update</button><button class="primary" id="physical-request">Request physical file</button>'}</div>
    <div>${file.docs.map(doc => `<div class="doc"><strong>${escapeHTML(doc.name)}</strong> ${doc.mandatory ? "" : '<small>Optional</small>'}
      <br><small>Hard copy: ${doc.hard ? "Filed" : "Missing"} · Soft copy: ${doc.soft ? "Saved" : "Missing"}</small></div>`).join("")}</div>`);
  if (admin()) {
    $("edit").onclick = () => programmeForm(file);
    $("print-file").onclick = () => {
      $("print-label").innerHTML = `<strong>${file.id}</strong><h3>${escapeHTML(file.name)}</h3><div>${escapeHTML(locationText(file))}</div>`;
      dialog.close();
      document.body.classList.add("label-mode");
      window.print();
      document.body.classList.remove("label-mode");
    };
  } else {
    $("update-request").onclick = () => requestForm(file,"update");
    $("physical-request").onclick = () => requestForm(file,"physical");
  }
}
function field(label,name,value="",type="text",required=true) {
  return `<label>${label}<input name="${name}" type="${type}" value="${escapeHTML(value)}" ${required ? "required" : ""}></label>`;
}
function programmeForm(file) {
  const editing = Boolean(file);
  openDialog(editing ? "Update programme" : "Register programme", `<form id="programme-form">
    ${field("Programme name","name",file?.name)}
    <div class="fields">${field("Programme date","date",file?.date ?? today(),"date")}${field("Batch","batch",file?.batch)}</div>
    <div class="fields">${field("Rack","rack",file?.rack,"text",false)}${field("Row","row",file?.row,"text",false)}</div>
    ${editing ? '<h3>Documentation checklist</h3><div id="docs"></div><button id="add-doc" type="button">+ Additional document</button>' : ""}
    <div class="error" role="alert"></div><button type="submit" class="primary">${editing ? "Save changes" : "Register programme"}</button>
  </form>`);
  function appendDoc(doc, core=false) {
    const row = document.createElement("div");
    row.className = "doc";
    row.innerHTML = `${core ? `<strong>${escapeHTML(doc.name)}</strong>` : field("Document name","doc-name",doc.name)}
      <div class="actions">${["hard","soft",...(!core ? ["mandatory"] : [])].map(key =>
        `<label class="inline"><input data-key="${key}" type="checkbox" ${doc[key] ? "checked" : ""}>${{hard:"Hard copy filed",soft:"Soft copy saved",mandatory:"Required"}[key]}</label>`).join("")}
      ${core ? "" : '<button type="button" data-remove>Remove</button>'}</div>`;
    if (!core) row.querySelector("[data-remove]").onclick = () => row.remove();
    $("docs").append(row);
  }
  if (editing) {
    file.docs.forEach((doc,index) => appendDoc(doc,index < 5));
    $("add-doc").onclick = () => {appendDoc({name:""}); $("docs").lastElementChild.querySelector("input").focus();};
  }
  submit($("programme-form"), async data => {
    const docs = editing ? [...$("docs").children].map((row,index) => {
      const checked = key => row.querySelector(`[data-key="${key}"]`)?.checked ?? false;
      return {name:index < 5 ? file.docs[index].name : row.querySelector('[name="doc-name"]').value,
        mandatory:index < 5 || checked("mandatory"),hard:checked("hard"),soft:checked("soft")};
    }) : undefined;
    delete data["doc-name"];
    await change({...data,action:editing ? "update" : "register",id:file?.id,version:file?.version,docs},
      editing ? "Programme updated." : "Programme registered.");
  });
}
function requestForm(file,kind) {
  openDialog(kind === "physical" ? "Request physical file" : "Request an update", `<p>${escapeHTML(file.name)}</p>
    <form id="request-form"><label>${kind === "physical" ? "Reason" : "What needs to change?"}<textarea name="note" required maxlength="1000" rows="4"></textarea></label>
    ${kind === "physical" ? `<div class="fields">${field("Preferred pickup","pickup",today(),"date")}${field("Expected return","due","","date")}</div>` : ""}
    <div class="error" role="alert"></div><button class="primary" type="submit">Send request</button></form>`);
  submit($("request-form"),data => change({...data,action:"request",file:file.id,kind},"Request sent."));
}
function overdueLoan(request) {
  return request.status === "checked out" && request.due < today();
}
const transitions = {update:{pending:["completed","declined"]},physical:{pending:["approved","declined"],approved:["checked out","declined"],"checked out":["returned"]}};
const actionLabels = {completed:"Mark completed",declined:"Decline",approved:"Approve reservation","checked out":"Record handover",returned:"Record return"};
function renderRequests() {
  const order = {pending:0,approved:1,"checked out":2};
  const records = [...state.requests].sort((a,b) => (order[a.status] ?? 3) - (order[b.status] ?? 3) || b.created - a.created);
  main.innerHTML = `<h1>${view}</h1><p>${admin() ? "Review file updates, reservations, and physical loans." : "Track your updates and physical file requests."}</p>
    ${records.length ? records.map(request => `<article class="request">
      <div class="row"><h3>${escapeHTML(fileById(request.file)?.name)}</h3>${overdueLoan(request) ? pill("Overdue","late") : pill(request.status)}</div>
      <p><strong>${request.kind === "physical" ? "Physical file" : "Programme update"}</strong> · ${request.file}
      ${admin() ? " · " + escapeHTML(request.by) : ""}</p>
      ${request.pickup ? `<p>Pickup ${format(request.pickup)} · Due ${format(request.due)}</p>` : ""}
      <p>${escapeHTML(request.note)}</p>
      ${request.reply ? `<p><strong>Admin note</strong> · ${escapeHTML(request.reply)}</p>` : ""}
      ${admin() ? `<div class="actions">${(transitions[request.kind][request.status] ?? []).map(target =>
        `<button data-request="${request.id}" data-target="${target}">${actionLabels[target]}</button>`).join("")}</div>` : ""}
    </article>`).join("") : '<div class="panel empty">No requests yet.</div>'}`;
  main.querySelectorAll("[data-request]").forEach(button => button.onclick = () => {
    const {request:id,target} = button.dataset;
    openDialog(actionLabels[target], `<form id="transition-form">
      <label>Note to faculty (optional)<textarea name="reply" maxlength="1000" rows="3"></textarea></label>
      ${target === "completed" ? "<p>Save the programme changes before marking the request completed.</p>" : ""}
      <div class="error" role="alert"></div><button type="submit" class="primary">${actionLabels[target]}</button>
    </form>`);
    submit($("transition-form"),data => change({...data,action:"transition",id,status:target},"Request updated."));
  });
}
function renderActivity() {
  main.innerHTML = `<h1>Activity</h1><p>Programme changes and request history.</p>
    <section class="panel table-wrap">${state.activity.length ? `<table><thead><tr><th>Action</th><th>File</th><th>By</th><th>When</th></tr></thead>
      <tbody>${[...state.activity].reverse().map(item => `<tr><td>${escapeHTML(item.action)}</td><td>${item.file}</td>
      <td>${escapeHTML(item.by)}</td><td>${escapeHTML(new Date(item.time * 1000).toLocaleString("en-IN"))}</td></tr>`).join("")}</tbody></table>` :
      '<div class="empty">No recorded activity yet.</div>'}</section>`;
}
function reportRange() {
  const start = new Date($("period").value + "T12:00:00");
  const end = new Date(start);
  if ($("report-type").value === "weekly") {
    start.setDate(start.getDate() - (start.getDay() + 6) % 7);
    end.setTime(start.getTime());
    end.setDate(end.getDate() + 6);
  } else {
    start.setDate(1);
    end.setMonth(end.getMonth() + 1,0);
  }
  return [start,end].map(day => day.toLocaleDateString("sv-SE"));
}
function renderReports() {
  main.innerHTML = `<h1>Documentation reports</h1><div class="filters">
    <select id="report-type" aria-label="Report type"><option value="monthly">Monthly</option><option value="weekly">Weekly</option></select>
    <label>Date in period<input type="date" value="${today()}" id="period"></label>
    <button id="report-print">Print / Save PDF</button><button id="csv">Download CSV</button>
    </div><div id="report"></div>`;
  function build() {
    if (!$("period").value) return;
    const [start,end] = reportRange();
    const files = state.files.filter(file => file.date >= start && file.date <= end).sort((a,b) => a.date.localeCompare(b.date));
    const complete = files.filter(file => !missing(file).length).length;
    $("report").innerHTML = `<h2>${format(start)} – ${format(end)}</h2><p>${files.length} programmes · ${complete} complete · ${files.length-complete} pending · ${files.reduce((sum,file) => sum + missing(file).length,0)} missing documents</p>
      <div class="panel table-wrap"><table><thead><tr><th>Programme</th><th>Date</th><th>Batch</th><th>Status</th><th>Missing copies</th></tr></thead><tbody>
      ${files.map(file => `<tr><td>${escapeHTML(file.name)}</td><td>${format(file.date)}</td><td>${escapeHTML(file.batch)}</td><td>${status(file)}</td><td>${escapeHTML(missingCopies(file))}</td></tr>`).join("")}
      ${files.length ? "" : '<tr><td colspan="5">No programme files in this period.</td></tr>'}</tbody></table></div>`;
    if ($("report-type").value === "monthly") {
      const cursor = new Date(start+"T12:00:00"), lines = [];
      while (cursor.toLocaleDateString("sv-SE") <= end) {
        const first = cursor.toLocaleDateString("sv-SE");
        cursor.setDate(cursor.getDate() + (7 - (cursor.getDay() + 6) % 7));
        const last = new Date(cursor);
        last.setDate(last.getDate()-1);
        const through = [end,last.toLocaleDateString("sv-SE")].sort()[0];
        const group = files.filter(file => file.date >= first && file.date <= through);
        lines.push(`<li>${format(first)} – ${format(through)} · ${group.length} programmes · ${group.filter(file => missing(file).length).length} pending</li>`);
      }
      $("report").insertAdjacentHTML("beforeend",`<section class="panel"><h3>Week-by-week summary</h3><ul>${lines.join("")}</ul></section>`);
    }
    $("csv").onclick = () => downloadReport(files,start);
  }
  $("report-print").onclick = () => window.print();
  $("period").onchange = $("report-type").onchange = build;
  build();
}
function missingCopies(file) {
  return missing(file).map(doc => `${doc.name} (${[!doc.hard && "hard",!doc.soft && "soft"].filter(Boolean).join(" and ")})`).join("; ");
}
function downloadReport(files,start) {
  const rows = [["File ID","Programme","Date","Batch","Documentation","Missing copies"],
    ...files.map(file => [file.id,file.name,file.date,file.batch,missing(file).length ? "Pending" : "Complete",missingCopies(file)])];
  const csv = rows.map(row => row.map(value => {
    const safe = /^[\s]*[=+@-]/.test(value) ? "'" + value : value;
    return '"' + safe.replaceAll('"','""') + '"';
  }).join(",")).join("\r\n");
  const url = URL.createObjectURL(new Blob(["\uFEFF",csv],{type:"text/csv;charset=utf-8"}));
  const link = document.createElement("a");
  link.href = url;
  link.download = `IQAC-report-${start}.csv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url),1000);
}
api("state").then(data => {state = data; render();}).catch(error => {
  if (error.status === 401) login();
  else main.textContent = error.status === 503 ? error.message : "The register could not be loaded. Refresh to retry.";
});
