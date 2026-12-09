"use strict";
const $ = id => document.getElementById(id);
const main = $("main"), dialog = $("dialog"), nav = $("nav");
let state, view = "Programmes", loginRole = "faculty", accountMode = "login", noticeTimer;
const rememberedEmailKey = "iqac-faculty-email";
function rememberedEmail(value) {
  try {
    if (value === undefined) return localStorage.getItem(rememberedEmailKey) || "";
    if (value) localStorage.setItem(rememberedEmailKey, value);
    else localStorage.removeItem(rememberedEmailKey);
  } catch {
    return "";
  }
}
const filters = {query:"", month:"", availability:""};
const escapeHTML = value => String(value ?? "").replace(/[&<>"']/g, char =>
  ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[char]);
const admin = () => state.user.role === "admin";
const today = () => new Date().toLocaleDateString("sv-SE");
const format = value => new Date(value + "T12:00:00").toLocaleDateString("en-IN",{day:"numeric",month:"short",year:"numeric"});
const locationText = file => file.rack ? `Rack ${file.rack}` : "Not assigned";
const missing = file => file.docs.filter(doc => doc.mandatory && (!doc.hard || !doc.soft));
const pill = (label, style="") => `<span class="pill ${style}">${escapeHTML(label)}</span>`;
const status = file => missing(file).length ? pill("Pending","warn") : pill("Complete","good");
const fileById = id => state.files.find(file => file.id === id);
const physicalById = id => state.physical_files.find(file => file.id === id);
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
const navIcons = {"Faculty Accounts":"user",Programmes:"folder",Racks:"location",Requests:"request","My Requests":"request",Reports:"reports",Activity:"activity"};


async function readApiResponse(response) {
  try {
    return await response.json();
  } catch {
    const message = response.status === 504 ? "The server took too long. Reopen the draft and try again." :
      "The server could not finish your request. Try again.";
    throw Object.assign(new Error(message), {status:response.status});
  }
}

async function api(path, data) {
  const response = await fetch("/api/" + path, data === undefined ? {} : {
    method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(data)
  });
  const payload = await readApiResponse(response);
  if (!response.ok) throw Object.assign(new Error(payload.error), {status:response.status,code:payload.code});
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
function passwordField(label, autocomplete, minimum=0) {
  return `<label>${label}<span class="password-field"><input required type="password" name="password" maxlength="256"
    ${minimum ? 'minlength="' + minimum + '"' : ""} autocomplete="${autocomplete}">
    <button type="button" data-show-password aria-pressed="false">Show</button></span></label>`;
}
function bindPasswordToggles(container) {
  container.querySelectorAll("[data-show-password]").forEach(button => {
    button.onclick = () => {
      const input = button.parentElement.querySelector("input");
      const show = input.type === "password";
      input.type = show ? "text" : "password";
      button.textContent = show ? "Hide" : "Show";
      button.setAttribute("aria-pressed", String(show));
    };
  });
}
async function passkey(offer, setupCode="", recoveryPassword) {
  const registration = ["enroll","backup"].includes(offer.passkey);
  const parser = registration ? "parseCreationOptionsFromJSON" : "parseRequestOptionsFromJSON";
  if (!window.PublicKeyCredential?.[parser]) {
    throw new Error("Passkey verification needs a current browser on a supported device.");
  }
  const publicKey = PublicKeyCredential[parser](offer.options);
  const credential = await (registration ? navigator.credentials.create({publicKey}) : navigator.credentials.get({publicKey}));
  if (!credential) throw new Error("Passkey verification was cancelled.");
  return api("passkey/finish",{challengeToken:offer.challengeToken,credential:credential.toJSON(),setupCode,password:recoveryPassword});
}
async function signedIn() {
  state = await api("state");
  accountMode = "login";
  view = "Programmes";
  render();
}
function enrollAdmin(offer) {
  openDialog("Set up your admin passkey",`<p>Enter your private setup code, then use your device to register a passkey.</p>
    <form id="enroll-form"><label>Admin setup code<input required name="setupCode" maxlength="256" type="password" autocomplete="off"></label>
    <div class="error" role="alert"></div><button class="primary" type="submit">Register passkey</button></form>`);
  submit($("enroll-form"), async data => {
    await passkey(offer,data.setupCode);
    dialog.close();
    await signedIn();
  });
}
function login() {
  if (dialog.open) dialog.close();
  $("account").hidden = true;
  nav.hidden = true;
  const signingUp = accountMode === "signup";
  const faculty = signingUp || loginRole === "faculty";
  const saved = faculty ? rememberedEmail() : "";
  const roleName = faculty ? "faculty" : "admin";
  main.innerHTML = `<section class="panel login">
    <h1>${signingUp ? "Create faculty account" : "Sign in"}</h1>
    <p>${signingUp ? "Use the invite code from your IQAC administrator." : "Access the programme file register."}</p>
    ${signingUp ? "" : `<div class="actions account-roles" aria-label="Account role">
      ${["faculty","admin"].map(role => `<button type="button" data-role="${role}" class="${loginRole === role ? "primary" : ""}" aria-pressed="${loginRole === role}">${role === "admin" ? "Admin" : "Faculty"}</button>`).join("")}</div>`}
    <form id="login-form">
      <label>Email<input required type="email" name="email" value="${escapeHTML(saved)}" maxlength="254" autocomplete="username"></label>
      ${passwordField("Password",signingUp ? "new-password" : "current-password",signingUp ? 6 : 0)}
      ${signingUp ? '<label>Faculty invite code<input required name="code" type="password" maxlength="256" autocomplete="off"></label>' : ""}
      ${faculty ? `<div class="remember-options">
        <label class="inline"><input type="checkbox" name="rememberEmail" ${saved ? "checked" : ""}> Remember my email</label>
        <label class="inline"><input type="checkbox" name="remember"> Remember me for 30 days</label>
      </div>` : '<p class="auth-note">Admin sign-in requires a registered passkey.</p>'}
      <div class="error" role="alert"></div>
      <button type="submit" class="primary">${signingUp ? "Create faculty account" : "Sign in as " + roleName}</button>
      <div class="login-links">
        <button type="button" id="account-mode" class="link">${signingUp ? "Back to sign in" : "Create a faculty account"}</button>
        ${!signingUp ? '<button type="button" id="forgot" class="link">Forgot password?</button>' : ""}
      </div>
    </form>
  </section>`;
  bindPasswordToggles(main);
  main.querySelectorAll("[data-role]").forEach(button => button.onclick = () => {
    loginRole = button.dataset.role;
    login();
    main.querySelector(`[data-role="${loginRole}"]`).focus();
  });
  $("account-mode").onclick = () => {
    accountMode = signingUp ? "login" : "signup";
    loginRole = "faculty";
    login();
    $("login-form").elements.email.focus();
  };
  if ($("forgot")) $("forgot").onclick = () => {
    const email = $("login-form").elements.email.value;
    if (faculty) forgotPassword(email);
    else recoverAdmin(email);
  };
  submit($("login-form"), async data => {
    const result = await api(accountMode,{...data,role:roleName,remember:data.remember === "on"});
    if (faculty) rememberedEmail(data.rememberEmail === "on" ? data.email.trim().toLowerCase() : "");
    if (result.passkey === "enroll") return enrollAdmin(result);
    if (result.passkey) await passkey(result);
    await signedIn();
  });
}
function forgotPassword(email) {
  openDialog("Request a password reset", `<p>Your IQAC administrator can issue a reset link for your faculty account.</p>
    <form id="forgot-form">${field("Faculty email","email",email,"email")}
    <div class="error" role="alert"></div><button class="primary" type="submit">Request reset</button></form>`);
  submit($("forgot-form"),async data => {
    await api("forgot",data);
    dialog.close();
    notice("If the email matches an active faculty account, the request will appear for your administrator.");
  });
}
function recoverAdmin(email) {
  openDialog("Reset admin password", `<p>Use a registered admin passkey, including your backup passkey, to reset your password.</p>
    <form id="admin-recovery-form">${field("Admin email","email",email,"email")}
    ${passwordField("New password","new-password",6)}
    <div class="error" role="alert"></div><button class="primary" type="submit">Verify passkey and reset</button></form>`);
  bindPasswordToggles(dialog);
  submit($("admin-recovery-form"),async data => {
    const offer = await api("admin-recovery",{email:data.email});
    await passkey(offer,"",data.password);
    dialog.close();
    notice("Admin password updated. Sign in with your new password.");
  });
}
function resetPassword(token) {
  history.replaceState(null,"",location.pathname + location.search);
  main.innerHTML = `<section class="panel login"><h1>Set a new password</h1>
    <form id="reset-form">${passwordField("New password","new-password",6)}
    <div class="error" role="alert"></div><button type="submit" class="primary">Save password</button></form></section>`;
  bindPasswordToggles(main);
  submit($("reset-form"), async data => {
    await api("reset",{password:data.password,token});
    state = undefined;
    loginRole = "faculty";
    login();
    notice("Password updated. Sign in with your new password.");
  });
}

function render() {
  if (!state) return login();
  $("account").hidden = false;
  $("account").innerHTML = `<div class="account-role" title="${escapeHTML(state.user.email)}">${icon("user")}${admin() ? "Admin" : escapeHTML(state.user.email)}</div>
    <button id="sign-out">${icon("logout")}Sign out</button>`;
  $("sign-out").onclick = async () => {
    try { await api("logout",{}); state = undefined; login(); }
    catch (error) { notice(error.message); }
  };
  nav.hidden = false;
  const pages = admin() ? ["Programmes","Racks","Requests","Reports","Activity","Faculty Accounts"] : ["Programmes","Racks","My Requests"];
  nav.innerHTML = pages.map(page => `<button data-view="${page}" ${page === view ? 'aria-current="page"' : ""}>${icon(navIcons[page])}${page}</button>`).join("");
  nav.querySelectorAll("button").forEach(button => button.onclick = async () => {
    view = button.dataset.view;
    try { state = await api("state"); render(); }
    catch (error) { if (error.status === 401) { state = undefined; login(); } else notice(error.message); }
  });
  if (view === "Programmes") renderProgrammes();
  else if (view === "Racks") renderRacks();
  else if (view === "Reports") renderReports();
  else if (view === "Activity") renderActivity();
  else if (view === "Faculty Accounts") renderAccounts();
  else renderRequests();
}
function renderRacks() {
  const files = state.physical_files;
  const counts = new Map();
  for (const programme of state.files) {
    if (!programme.deleted_at && programme.physical_file) {
      const id = programme.physical_file;
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
  }
  const racks = [...new Set(files.map(file => file.rack))].sort((a,b) => a.localeCompare(b,undefined,{numeric:true}));
  const checkout = state.requests.filter(request => request.status === "checked out");
  main.innerHTML = `<div class="title-row page-heading"><div><h1>Racks</h1><p>Find the physical files kept in each rack.</p></div>
    ${admin() ? '<button class="primary" id="register-physical">+ Register file</button>' : ""}</div>
    ${admin() ? `<div class="stats">
      <button class="stat" data-loan-filter=""><span class="stat-icon">${icon("folder")}</span><span>Registered files<strong>${files.length}</strong></span></button>
      <button class="stat" data-loan-filter="soon"><span class="stat-icon">${icon("calendar")}</span><span>Due soon<strong>${checkout.filter(dueSoon).length}</strong></span></button>
      <button class="stat" data-loan-filter="overdue"><span class="stat-icon">${icon("activity")}</span><span>Overdue returns<strong>${checkout.filter(overdueLoan).length}</strong></span></button>
    </div>` : ""}
    <div class="filters">
      <label class="search-field rack-search">${icon("search")}<input id="rack-search" type="search" placeholder="Search file name, ID or rack" aria-label="Search physical files"></label>
      <select id="rack-filter" aria-label="Select rack"><option value="all">All racks</option>
      ${racks.map((rack,index) => `<option value="${index}">${escapeHTML(rack ? locationText({rack}) : "Rack unassigned")}</option>`).join("")}</select>
      ${admin() ? '<select id="loan-filter" aria-label="Return status"><option value="">All return statuses</option><option value="soon">Due soon</option><option value="overdue">Overdue</option></select>' : ""}
    </div><div id="rack-list"></div>`;
  let loanFilter = "";
  function renderGroups() {
    const query = $("rack-search").value.trim().toLowerCase();
    const rackIndex = $("rack-filter").value;
    const loanIDs = new Set(checkout.filter(loanFilter === "soon" ? dueSoon : overdueLoan).map(r => r.physical_file));
    const visible = files.filter(file => (!loanFilter || loanIDs.has(file.id))
      && (rackIndex === "all" || file.rack === racks[Number(rackIndex)])
      && physicalSearchText(file).includes(query));
    const byRack = Map.groupBy(visible,file => file.rack);
    $("rack-list").innerHTML = racks.filter(rack => byRack.has(rack)).map(rack => `<section class="panel register rack-group">
      <h2>${escapeHTML(rack ? locationText({rack}) : "Rack unassigned")}</h2>
      <table><thead><tr><th scope="col">Physical file</th><th scope="col">Programmes</th><th scope="col">Availability</th></tr></thead>
      <tbody>${byRack.get(rack).sort((a,b) => a.name.localeCompare(b.name)).map(file => `<tr>
        <td class="programme-cell"><button type="button" class="link" data-physical="${file.id}">${escapeHTML(file.name)}</button><small>${file.id}</small></td>
        <td data-label="Programmes">${counts.get(file.id) ?? 0}</td>
        <td data-label="Availability">${pill(file.availability,file.availability === "Available" ? "good" : "warn")}</td>
      </tr>`).join("")}</tbody></table></section>`).join("") || '<section class="panel empty">No physical files match this view.</section>';
    $("rack-list").querySelectorAll("[data-physical]").forEach(button => {
      button.onclick = () => physicalDetails(physicalById(button.dataset.physical));
    });
  }
  $("rack-search").oninput = $("rack-filter").onchange = renderGroups;
  if (admin()) {
    $("register-physical").onclick = () => physicalForm();
    $("loan-filter").onchange = event => {loanFilter = event.target.value; renderGroups();};
    main.querySelectorAll("[data-loan-filter]").forEach(button => button.onclick = () => {
      $("loan-filter").value = loanFilter = button.dataset.loanFilter;
      $("rack-search").value = "";
      $("rack-filter").value = "all";
      renderGroups();
    });
  }
  renderGroups();
}
function physicalSearchText(file) {
  return [file.name,file.id,locationText(file)].join(" ").toLowerCase();
}
function physicalDetails(file) {
  const programmes = state.files.filter(programme => !programme.deleted_at && programme.physical_file === file.id)
    .sort((a,b) => b.date.localeCompare(a.date));
  openDialog(file.name,`<p><span class="code">${file.id}</span> · ${escapeHTML(locationText(file))} · ${pill(file.availability)}</p>
    <div class="actions">${admin() ? '<button id="edit-physical" class="primary">Update file</button><button id="print-file">Print label</button>' :
      '<button id="borrow-physical" class="primary">Request physical file</button>'}</div>
    <section class="linked-programmes"><h3>Linked programmes</h3>
    ${programmes.length ? programmes.map(programme => `<div class="doc row">
      <div><button type="button" class="link" data-programme="${programme.id}">${escapeHTML(programme.name)}</button>
      <br><small>${format(programme.date)} · ${escapeHTML(programme.batch)}</small></div>${status(programme)}</div>`).join("") :
      "<p>No programmes linked yet.</p>"}</section>`);
  dialog.querySelectorAll("[data-programme]").forEach(button => {
    button.onclick = () => details(fileById(button.dataset.programme));
  });
  if (admin()) {
    $("edit-physical").onclick = () => physicalForm(file);
    $("print-file").onclick = () => {
      $("print-label").innerHTML = `<strong>${file.id}</strong><h3>${escapeHTML(file.name)}</h3><div>${escapeHTML(locationText(file))}</div>`;
      dialog.close();
      document.body.classList.add("label-mode");
      window.print();
      document.body.classList.remove("label-mode");
    };
  } else {
    $("borrow-physical").onclick = () => requestForm(null,"physical",file);
  }
}
function physicalForm(file) {
  const racks = [...new Set(state.physical_files.map(item => item.rack).filter(Boolean))].sort();
  openDialog(file ? "Update physical file" : "Register physical file", `<form id="physical-form">
    ${field("File label","name",file?.name)}
    <label>Rack<input name="rack" required maxlength="40" list="known-racks" value="${escapeHTML(file?.rack)}"></label>
    <datalist id="known-racks">${racks.map(rack => `<option value="${escapeHTML(rack)}"></option>`).join("")}</datalist>
    <div class="error" role="alert"></div>
    <button type="submit" class="primary">${file ? "Save changes" : "Register file"}</button></form>`);
  submit($("physical-form"),async data => {
    await change({...data,action:file ? "update_file" : "register_file",id:file?.id,version:file?.version},
      file ? "Physical file updated." : "Physical file registered.");
    if (file) physicalDetails(physicalById(file.id));
  });
}
function bindPhysicalPicker(selected) {
  const select = $("physical-picker");
  const files = [...state.physical_files].sort((a,b) => a.name.localeCompare(b.name));
  function renderOptions(query,value) {
    select.innerHTML = '<option value="">Unlinked</option>' + files
      .filter(file => file.id === value || physicalSearchText(file).includes(query))
      .map(file => `<option value="${file.id}">${escapeHTML(`${file.name} · ${file.id} · ${locationText(file)}`)}</option>`).join("");
    select.value = value;
    $("picker-status").textContent = select.options.length === 1
      ? "No matching files. Register the physical file in Racks first." : "";
  }
  renderOptions("",selected ?? "");
  $("physical-search").oninput = event => renderOptions(event.target.value.trim().toLowerCase(),select.value);
}
function renderProgrammes() {
  const overdue = admin() ? state.requests.filter(overdueLoan).length : 0;
  const months = [...new Set(state.files.map(file => file.date.slice(0,7)))].sort().reverse();
  const activeFiles = state.files.filter(file => !file.deleted_at);
  const summary = [
    {label:"Programmes recorded", count:activeFiles.length, filter:"", glyph:"folder"},
    {label:"Unlinked programmes", count:activeFiles.filter(file => !file.physical_file).length, filter:"Unlinked", glyph:"location"},
    {label:"Overdue returns", count:overdue, filter:"Overdue", glyph:"calendar"}
  ];
  main.innerHTML = `<div class="title-row page-heading"><div><h1>Programmes</h1><p>Track documentation and link programmes to their physical files.</p></div>
    ${admin() ? '<button class="primary" id="register">+ Add programme</button>' : ""}</div>
    ${admin() ? `<div class="stats">${summary.map(({label,count,filter,glyph}) => `<button class="stat" data-filter="${filter}">
      <span class="stat-icon">${icon(glyph)}</span><span>${label}<strong>${count}</strong></span></button>`).join("")}</div>` : ""}
    <section class="panel register" aria-label="Programme register">
      <div class="filters register-filters">
        <label class="search-field">${icon("search")}<input id="search" type="search" placeholder="Search programme, file ID or location" aria-label="Search files"></label>
        <select id="month" aria-label="Programme month"><option value="">All months</option>${months.map(month => `<option value="${month}">${new Date(month+"-01T12:00:00").toLocaleDateString("en-IN",{month:"long",year:"numeric"})}</option>`).join("")}</select>
        <select id="availability" aria-label="Physical availability"><option value="">All programmes</option>${["Available","Reserved","Checked out","Unlinked",...(admin() ? ["Overdue","Deleted"] : [])].map(option => `<option>${option}</option>`).join("")}</select>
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
    renderProgrammes();
  });
  if (admin()) $("register").onclick = () => programmeForm();
  renderFileRows();
}
function renderFileRows() {
  const query = filters.query.trim().toLowerCase();
  const overdueFiles = new Set(state.requests.filter(overdueLoan).map(request => request.physical_file));
  const records = state.files.filter(file => {
    const linked = physicalById(file.physical_file);
    const match = [file.name,file.id,file.batch,linked ? physicalSearchText(linked) : ""].join(" ").toLowerCase().includes(query);
    const filter = filters.availability;
    const available = !filter || (filter === "Unlinked" ? !file.physical_file : filter === "Overdue" ? overdueFiles.has(file.physical_file) : file.availability === filter);
    const inView = filter === "Deleted" ? admin() && Boolean(file.deleted_at) : !file.deleted_at && available;
    return match && file.date.startsWith(filters.month) && inView;
  }).sort((a,b) => b.date.localeCompare(a.date));
  $("file-list").innerHTML = records.length ? `<table><thead><tr><th scope="col">Programme</th><th scope="col">Batch</th><th scope="col">Linked file</th><th scope="col">Documentation</th><th scope="col" colspan="2">Availability</th></tr></thead>
    <tbody>${records.map(file => {
    const linked = physicalById(file.physical_file);
    return `<tr data-record="${file.id}">
    <td class="programme-cell"><button class="link" data-file="${file.id}">${escapeHTML(file.name)}</button>
    <small>${format(file.date)} · <span class="code">${file.id}</span></small></td>
    <td data-label="Batch">${escapeHTML(file.batch)}</td><td data-label="Linked file">${linked ? `${escapeHTML(linked.name)}<br><small>${linked.id} · ${escapeHTML(locationText(linked))}</small>` : "Unlinked"}</td>
    <td data-label="Documentation">${status(file)}</td><td data-label="Availability">${file.deleted_at ? pill("Deleted","late") : pill(file.availability,file.availability === "Available" ? "good" : "warn")}</td>
    <td class="open-chevron">${icon("next")}</td></tr>`;}).join("")}</tbody></table>`
    : '<div class="empty">No programmes match this view.</div>';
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
  if (file.deleted_at && admin()) {
    openDialog(file.name,`<p>This programme is in Deleted. Restore it to return it to the register.</p>
      <form id="restore-programme"><div class="error" role="alert"></div>
      <button class="primary" type="submit">Restore programme</button></form>`);
    submit($("restore-programme"), () => change({action:"restore",id:file.id,version:file.version},"Programme restored."));
    return;
  }
  const linked = physicalById(file.physical_file);
  openDialog(file.name,`<p>${format(file.date)} · ${escapeHTML(file.batch)} · <span class="code">${file.id}</span></p>
    <p>${status(file)}</p>
    ${linked ? `<div class="linked-file"><div><strong>${escapeHTML(linked.name)}</strong><br>
      <small>${linked.id} · ${escapeHTML(locationText(linked))}</small></div>${pill(linked.availability)}
      <button id="open-linked" type="button">Open physical file</button></div>` : "<p>Physical file: Unlinked</p>"}
    <div class="actions">${admin() ? '<button class="primary" id="edit">Update programme</button><button id="delete-file" class="danger">Delete programme</button>' :
      `<button id="update-request">Request an update</button>${linked ? '<button class="primary" id="physical-request">Request physical file</button>' : ""}`}
      ${file.drive_url ? `<a class="drive-link" href="${escapeHTML(file.drive_url)}" target="_blank" rel="noopener noreferrer">Open Google Drive</a>` : ""}</div>
    <section class="programme-report-entry"><h3>Programme report</h3><button id="programme-report" type="button">${admin() ? "Manage report" : "View report"}</button></section>
    <div>${file.docs.map(doc => `<div class="doc"><strong>${escapeHTML(doc.name)}</strong> ${doc.mandatory ? "" : '<small>Optional</small>'}
      <br><small>Hard copy: ${doc.hard ? "Filed" : "Missing"} · Soft copy: ${doc.soft ? "Saved" : "Missing"}</small></div>`).join("")}</div>`);
  $("programme-report").onclick = () => showProgrammeReport(file);
  if (linked) $("open-linked").onclick = () => physicalDetails(linked);
  if (admin()) {
    $("edit").onclick = () => programmeForm(file);
    $("delete-file").onclick = () => {
      openDialog("Delete programme",`<p>Move <strong>${escapeHTML(file.name)}</strong> to Deleted? You can restore it from the file filter.</p>
        <form id="delete-programme"><div class="error" role="alert"></div>
        <button class="danger" type="submit">Delete programme</button></form>`);
      submit($("delete-programme"), () => change({action:"delete",id:file.id,version:file.version},"Programme moved to Deleted."));
    };

  } else {
    $("update-request").onclick = () => requestForm(file,"update");
    if (linked) $("physical-request").onclick = () => requestForm(file,"physical",linked);
  }
}
function field(label,name,value="",type="text",required=true) {
  return `<label>${label}<input name="${name}" type="${type}" value="${escapeHTML(value)}" ${required ? "required" : ""}></label>`;
}
function programmeForm(file) {
  const editing = Boolean(file);
  openDialog(editing ? "Update programme" : "Add programme", `<form id="programme-form">
    ${field("Programme name","name",file?.name)}
    <div class="fields">${field("Programme date","date",file?.date ?? today(),"date")}${field("Batch","batch",file?.batch)}</div>
    <label>Find a physical file<input id="physical-search" type="search" placeholder="Search by file label, ID or rack"></label>
    <label>Physical file<select id="physical-picker" name="physical_file"></select></label>
    <small id="picker-status" aria-live="polite"></small>
    ${field("Google Drive link (optional)","drive_url",file?.drive_url,"url",false)}
    ${editing ? '<h3>Documentation checklist</h3><div id="docs"></div><button id="add-doc" type="button">+ Additional document</button>' : ""}
    <div class="error" role="alert"></div><button type="submit" class="primary">${editing ? "Save changes" : "Add programme"}</button>
  </form>`);
  bindPhysicalPicker(file?.physical_file);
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
    const record = {...data,action:editing ? "update" : "register",id:file?.id,version:file?.version,docs};
    const message = editing ? "Programme updated." : "Programme registered.";
    try {
      await change(record,message);
    } catch (error) {
      if (error.code !== "duplicate_programme") throw error;
      if (window.confirm(error.message + " Save this programme anyway?")) {
        await change({...record,allow_duplicate:true},message);
      }
    }
  });
}
function requestForm(programme,kind,physical) {
  openDialog(kind === "physical" ? "Request physical file" : "Request an update", `<p>${escapeHTML(physical?.name ?? programme?.name)}</p>
    <form id="request-form"><label>${kind === "physical" ? "Reason" : "What needs to change?"}<textarea name="note" required maxlength="1000" rows="4"></textarea></label>
    ${kind === "physical" ? `<div class="fields">${field("Preferred pickup","pickup",today(),"date")}${field("Expected return","due","","date")}</div>` : ""}
    <div class="error" role="alert"></div><button class="primary" type="submit">Send request</button></form>`);
  submit($("request-form"),data => change({...data,action:"request",file:programme?.id,physical_file:physical?.id,kind},"Request sent."));
}
function indiaDate(offset=0) {
  return new Date(Date.now() + offset * 86400000).toLocaleDateString("sv-SE",{timeZone:"Asia/Kolkata"});
}
function overdueLoan(request) {
  return request.status === "checked out" && request.due < indiaDate();
}
function dueSoon(request) {
  return request.status === "checked out" && [indiaDate(),indiaDate(1)].includes(request.due);
}
const transitions = {update:{pending:["completed","declined"]},physical:{pending:["approved","declined"],approved:["checked out","declined"],"checked out":["returned"]}};
const actionLabels = {completed:"Mark completed",declined:"Decline",approved:"Approve reservation","checked out":"Record handover",returned:"Record return"};
function renderRequests() {
  const order = {pending:0,approved:1,"checked out":2};
  const records = [...state.requests].sort((a,b) => (order[a.status] ?? 3) - (order[b.status] ?? 3) || b.created - a.created);
  main.innerHTML = `<h1>${view}</h1><p>${admin() ? "Review file updates, reservations, and physical loans." : "Track your updates and physical file requests."}</p>
    ${records.length ? records.map(request => `<article class="request">
      <div class="row"><h3>${escapeHTML(request.fileName || fileById(request.file)?.name || request.file)}</h3>${overdueLoan(request) ? pill("Overdue","late") : dueSoon(request) ? pill(request.due === indiaDate() ? "Due today" : "Due tomorrow","warn") : pill(request.status)}</div>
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
    <div><input type="date" value="${today()}" id="period" aria-label="Report date"></div>
    <button id="report-print">Print / Save PDF</button><button id="csv">Download CSV</button>
    </div><div id="report"></div>`;
  function build() {
    if (!$("period").value) return;
    const [start,end] = reportRange();
    const files = state.files.filter(file => !file.deleted_at && file.date >= start && file.date <= end).sort((a,b) => a.date.localeCompare(b.date));
    const complete = files.filter(file => !missing(file).length).length;
    $("report").innerHTML = `<h2>${format(start)} – ${format(end)}</h2><p>${files.length} programmes · ${complete} complete · ${files.length-complete} pending · ${files.reduce((sum,file) => sum + missing(file).length,0)} missing documents</p>
      <div class="panel table-wrap"><table><thead><tr><th>Programme</th><th>Date</th><th>Batch</th><th>Status</th><th>Missing copies</th></tr></thead><tbody>
      ${files.map(file => `<tr><td>${escapeHTML(file.name)}</td><td>${format(file.date)}</td><td>${escapeHTML(file.batch)}</td><td>${status(file)}</td><td>${escapeHTML(missingCopies(file))}</td></tr>`).join("")}
      ${files.length ? "" : '<tr><td colspan="5">No programmes in this period.</td></tr>'}</tbody></table></div>`;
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
  const rows = [["Programme ID","Programme","Date","Batch","Documentation","Missing copies"],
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
const resetToken = new URLSearchParams(location.hash.slice(1)).get("reset");
if (resetToken) resetPassword(resetToken);
else api("state").then(data => {state = data; render();}).catch(error => {
  if (error.status === 401) login();
  else main.textContent = error.status === 503 ? error.message : "The register could not be loaded. Refresh to retry.";
});

const accountActions = {
  grant:"Grant admin access", revoke:"Revoke admin access", reset:"Issue reset link",
  disable:"Disable account", restore:"Restore account"
};
async function adminAction(path,data) {
  try {
    return await api(path,data);
  } catch (error) {
    if (error.status !== 428) throw error;
    await passkey(await api("passkey/start",{purpose:"confirm"}));
    return api(path,data);
  }
}
function accountSecret(title,value,message) {
  openDialog(title,`<p>${message}</p><label>Copy and share privately
    <input id="account-secret" readonly value="${escapeHTML(value)}"></label>`);
  $("account-secret").onclick = event => event.target.select();
  $("account-secret").select();
}
async function renderAccounts() {
  main.innerHTML = `<div class="title-row page-heading"><div><h1>Faculty accounts</h1>
    <p>Manage staff access and faculty password resets.</p></div>
    <button id="backup-passkey">Add backup passkey</button></div>
    <section class="panel"><label>Search by email<input type="search" id="account-search"></label>
    <div id="account-list" class="table-wrap" aria-live="polite">Loading accounts…</div></section>
    <section class="panel"><h2>Account activity</h2><div id="account-events" class="table-wrap"></div></section>`;
  const list = $("account-list");
  const backup = $("backup-passkey");
  backup.onclick = async () => {
    backup.disabled = true;
    try {
      await passkey(await adminAction("passkey/start",{purpose:"backup"}));
      notice("Backup passkey registered.");
      renderAccounts();
    } catch (error) {
      notice(error.message);
    } finally {
      backup.disabled = false;
    }
  };
  let data;
  try {
    data = await api("accounts");
  } catch (error) {
    list.textContent = error.message;
    return;
  }
  if (!list.isConnected) return;
  const time = value => value ? new Date(value * 1000).toLocaleString("en-IN") : "—";
  $("account-events").innerHTML = data.events.length ? `<table><thead><tr><th>Event</th><th>Account</th><th>By</th><th>When</th></tr></thead><tbody>
    ${data.events.map(event => `<tr><td>${escapeHTML(event.event)}</td><td>${escapeHTML(event.email)}</td>
      <td>${escapeHTML(event.actor)}</td><td>${time(event.time)}</td></tr>`).join("")}</tbody></table>`
    : '<p class="empty">No account activity yet.</p>';
  function renderRows() {
    const query = $("account-search").value.trim().toLowerCase();
    const accounts = data.accounts.filter(account => account.email.toLowerCase().includes(query));
    list.innerHTML = `<table><thead><tr><th>Email</th><th>Role</th><th>Status</th><th>Last sign-in</th><th>Actions</th></tr></thead><tbody>
      ${accounts.map(account => {
        const actions = account.disabled ? ["restore"] : account.role === "faculty" ? ["reset","grant","disable"] :
          account.email === state.user.email ? [] : ["revoke","disable"];
        const resetStatus = account.resetExpires * 1000 > Date.now() ? "Reset link issued" : "Reset requested";
        return `<tr><td>${escapeHTML(account.email)}</td><td>${pill(account.role)}</td>
          <td>${account.disabled ? "Disabled" : "Active"}${account.requested ? `<br><small>${resetStatus}</small>` : ""}</td>
          <td>${time(account.lastSignIn)}</td><td><div class="account-actions">${actions.map(action =>
            `<button class="link" data-account-action="${action}" data-email="${escapeHTML(account.email)}">${accountActions[action]}</button>`).join("")}</div></td></tr>`;
      }).join("")}
      ${accounts.length ? "" : '<tr><td colspan="5">No matching accounts.</td></tr>'}</tbody></table>`;
    list.querySelectorAll("[data-account-action]").forEach(button => button.onclick = () => {
      const {accountAction:action,email} = button.dataset;
      openDialog(accountActions[action],`<p>${escapeHTML(email)}</p><form id="account-action-form">
        <div class="error" role="alert"></div><button type="submit" class="primary">${accountActions[action]}</button></form>`);
      submit($("account-action-form"),async () => {
        const result = await adminAction("accounts/action",{email,action});
        if (result.resetToken) {
          const link = new URL(location.origin);
          link.hash = "reset=" + encodeURIComponent(result.resetToken);
          accountSecret("Faculty password reset",link.href,"This link is valid for 30 minutes and can be used once.");
        } else if (result.setupCode) {
          accountSecret("Admin setup code",result.setupCode,"Share this one-time code with this person so they can register their passkey at Admin sign-in.");
        } else {
          dialog.close();
          notice("Account updated.");
        }
        renderAccounts();
      });
    });
  }
  $("account-search").oninput = renderRows;
  renderRows();
}
