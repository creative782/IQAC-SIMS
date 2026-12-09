"use strict";

const reportAssetKinds = ["poster","photo","word","pdf"];
const reportApi = (programme, operation="") => "programme-report/" + programme.id + (operation ? "/" + operation : "");

function reportDocumentLink(programme, scope, kind, version, download=false) {
  return `/api/${reportApi(programme,scope + "/" + kind)}?v=${encodeURIComponent(version)}${download ? "&download=1" : ""}`;
}

async function showProgrammeReport(programme) {
  openDialog("Programme report", `<p>${escapeHTML(programme.name)}</p><div id="programme-report-panel" aria-live="polite">Loading report…</div>`);
  const panel = $("programme-report-panel");
  try {
    const report = await api(reportApi(programme));
    if (panel.isConnected && dialog.open) renderProgrammeReport(programme, report, panel);
  } catch (error) {
    panel.textContent = error.message;
  }
}

function renderProgrammeReport(programme, report, panel) {
  const published = report.published;
  const draft = report.draft;
  const drive = report.drive;
  const canUpload = drive?.folderLinked && drive.connected && !drive.uploaded;
  panel.innerHTML = `
    <div class="panel report-summary">
      <h3>Published report</h3>
      ${published ? `<p>Published ${escapeHTML(new Date(published.time * 1000).toLocaleDateString("en-IN"))}</p>
        <div class="actions">
          <a class="drive-link" target="_blank" rel="noopener" href="${reportDocumentLink(programme,"published","pdf",published.version)}">View PDF</a>
          <a class="drive-link" href="${reportDocumentLink(programme,"published","pdf",published.version,true)}">Download PDF</a>
          ${admin() && published.word ? `<a class="drive-link" href="${reportDocumentLink(programme,"published","word",published.version,true)}">Download Word</a>` : ""}
          ${admin() ? '<button type="button" id="delete-published-report" class="danger">Delete published report</button>' : ""}
        </div>
        ${admin() && drive ? `<p class="report-message">${escapeHTML(drive.uploaded ? "Uploaded to the linked Google Drive folder." :
          !drive.folderLinked ? "Link a Google Drive folder in the programme to upload this report." :
          !drive.connected ? "Connect the college Google Drive account to upload this report." :
          drive.error || "This report is ready to upload to Google Drive.")}</p>
          ${canUpload ? `<form id="sync-report-drive"><div class="error" role="alert"></div>
            <button type="submit">${drive.error ? "Retry Drive upload" : "Upload to Drive"}</button></form>` : ""}` : ""}` : "<p>No report has been published yet.</p>"}
    </div>
    ${admin() ? `<div class="actions">
      ${draft ? '<button class="primary" id="resume-report">Continue private draft</button><button type="button" id="delete-report-draft" class="danger">Delete draft</button>' : `
        <button class="primary" id="template-report">Create from template</button>
        <button id="upload-report">Upload existing report</button>
        ${published ? '<button id="revise-report">Start revision</button>' : ""}`}
    </div>
    <div id="report-delete-error" class="error" role="alert"></div>
    ${!report.storageReady ? '<p class="report-message">Connect private report storage before uploading attachments.</p>' : ""}
    ${!report.converterReady ? '<p class="report-message">Uploaded Word files may need a matching PDF. Reports created from the IQAC template can be previewed directly.</p>' : ""}` : ""}`;
  if (!admin()) return;
  if (published && canUpload) submit($("sync-report-drive"), async () => {
    const result = await api(reportApi(programme,"syncdrive"),{revision:published.version});
    if (panel.isConnected && dialog.open) renderProgrammeReport(programme,result,panel);
    if (result.drive.uploaded) notice("Report uploaded to Google Drive.");
  });
  if (published) $("delete-published-report").onclick = () => deleteProgrammeReport(programme, panel, "published", published.version);
  if (draft) $("delete-report-draft").onclick = () => deleteProgrammeReport(programme, panel, "draft", draft.revision);
  if (draft) $("resume-report").onclick = () => editProgrammeReport(programme,report,draft);
  else {
    $("template-report").onclick = () => editProgrammeReport(programme,report,{mode:"template"});
    $("upload-report").onclick = () => editProgrammeReport(programme,report,{mode:"upload"});
    if (published) $("revise-report").onclick = () => editProgrammeReport(programme,report,{...report.source,revision:"",preview:false,word:false});
  }
}

async function deleteProgrammeReport(programme, panel, scope, revision) {
  const isDraft = scope === "draft";
  const confirmation = isDraft ? `Delete the private draft for ${programme.name}?` :
    `Delete the published report for ${programme.name} from IQAC SIMS? Any copies in Google Drive will remain.`;
  if (!window.confirm(confirmation)) return;
  const errorBox = $("report-delete-error");
  const buttons = panel.querySelectorAll("button");
  buttons.forEach(button => {button.disabled = true;});
  errorBox.textContent = "";
  try {
    const report = await api(reportApi(programme,"delete/" + scope),{revision});
    if (panel.isConnected && dialog.open) renderProgrammeReport(programme,report,panel);
    notice(isDraft ? "Report draft deleted." : "Published report deleted.");
  } catch (error) {
    errorBox.textContent = error.message;
  } finally {
    buttons.forEach(button => {button.disabled = false;});
  }
}

async function reportUpload(programme, kind, file) {
  if (file.size > 4000000) throw new Error(`${file.name} exceeds the 4 MB upload limit.`);
  const response = await fetch("/api/" + reportApi(programme,"upload/" + kind),{
    method:"POST",headers:{"Content-Type":"application/octet-stream","X-Report-Filename":encodeURIComponent(file.name)},
    body:file
  });
  const result = await readApiResponse(response);
  if (!response.ok) throw new Error(result.error || "The attachment could not be uploaded.");
  return result;
}

function reportTextField(label, key, fields) {
  return `<label>${label}<textarea name="${key}" rows="4" maxlength="5000">${escapeHTML(fields[key])}</textarea></label>`;
}

function editProgrammeReport(programme, report, draft) {
  let revision = draft.revision || "";
  const fields = draft.fields || {};
  const attachments = Object.fromEntries(reportAssetKinds.map(kind => [kind,[...(draft.assets?.[kind] || [])]]));
  const uploader = (label,kind,accept) => `<div class="report-attachment">
    <label>${label}<input type="file" id="report-upload-${kind}" accept="${accept}" ${kind === "photo" ? "multiple" : ""}></label>
    <ul id="report-assets-${kind}" class="report-assets"></ul></div>`;
  openDialog("Edit programme report", `<p>${escapeHTML(programme.name)} · ${format(programme.date)} · Private draft</p>
    <button type="button" class="link" id="report-back">Back to programme report</button>
    <form id="report-draft-form">
      <label>Report source<select name="mode" id="report-mode">
        <option value="template">Create from template</option><option value="upload">Upload existing report</option>
      </select></label>
      <div id="report-template-fields" class="report-fields">
        ${uploader("Event poster (JPG or PNG)","poster",".jpg,.jpeg,.png")}
        ${uploader("Geo-tagged photos (JPG or PNG, up to 8)","photo",".jpg,.jpeg,.png")}
        <div class="fields">
          ${field("Venue","venue",fields.venue,"text",false)}
          ${field("Number of participants","participants",fields.participants,"text",false)}
          ${field("Event type","event_type",fields.event_type,"text",false)}
        </div>
        ${reportTextField("Objective & Expected Outcome","objective_outcome",fields)}
        ${reportTextField("Profile of the Resource Person","resource_profile",fields)}
        ${reportTextField("Brief Summary of the Event","summary",fields)}
      </div>
      <div id="report-upload-fields" class="report-fields">
        ${uploader("Word report (editable copy)","word",".docx")}
      </div>
      ${uploader("Matching PDF report (optional)","pdf",".pdf")}
      <p>Attach a PDF if you already have one. Without automatic conversion, prepare the Word draft, save it as PDF in Word, and attach it here.</p>
      <small>Up to 4 MB per attachment.</small>
      <div class="error" role="alert"></div>
      <div class="actions">
        <button type="submit" id="save-report-draft">Save draft</button>
        <button type="button" id="prepare-word-report">Prepare Word draft</button>
        <button type="button" class="primary" id="generate-report-preview">Prepare PDF preview</button>
      </div>
    </form>
    <div id="report-word-download" class="actions" hidden></div>
    <section id="report-review" class="report-review" hidden></section>`);
  const form = $("report-draft-form");
  const review = $("report-review");
  const wordDownload = $("report-word-download");
  const mode = $("report-mode");
  const saveButton = $("save-report-draft");
  const generateButton = $("generate-report-preview");
  const wordButton = $("prepare-word-report");
  let busy = false;
  mode.value = draft.mode;
  function hidePreview() {
    review.hidden = true;
    wordDownload.hidden = true;
  }
  function showMode() {
    $("report-template-fields").hidden = mode.value !== "template";
    $("report-upload-fields").hidden = mode.value !== "upload";
  }
  form.addEventListener("input",hidePreview);
  mode.onchange = () => {showMode(); hidePreview();};
  showMode();
  $("report-back").onclick = () => showProgrammeReport(programme);

  function renderAttachments(kind) {
    const list = $("report-assets-" + kind);
    list.innerHTML = attachments[kind].map((asset,index) => `<li><span>${escapeHTML(asset.name)}</span><div class="actions">
      ${kind === "photo" && index > 0 ? `<button type="button" data-index="${index}" data-move="-1" aria-label="Move photo up">↑</button>` : ""}
      ${kind === "photo" && index + 1 < attachments[kind].length ? `<button type="button" data-index="${index}" data-move="1" aria-label="Move photo down">↓</button>` : ""}
      <button type="button" data-index="${index}">Remove</button></div></li>`).join("");
    list.querySelectorAll("button").forEach(button => button.onclick = () => {
      if (busy) return;
      const index = Number(button.dataset.index);
      const change = Number(button.dataset.move);
      if (change) {
        const [asset] = attachments[kind].splice(index,1);
        attachments[kind].splice(index + change,0,asset);
      } else attachments[kind].splice(index,1);
      renderAttachments(kind);
      hidePreview();
    });
  }
  reportAssetKinds.forEach(renderAttachments);

  async function saveDraft() {
    const selectedMode = mode.value;
    const values = Object.fromEntries(new FormData(form));
    const active = selectedMode === "template" ? ["poster","photo","pdf"] : ["word","pdf"];
    for (const kind of active) {
      const control = $("report-upload-" + kind);
      const selected = [...control.files];
      if (!selected.length) continue;
      if (kind === "photo" && selected.length + attachments.photo.length > 8) {
        throw new Error("Choose up to eight geo-tagged photos.");
      }
      const uploaded = [];
      for (const file of selected) uploaded.push(await reportUpload(programme,kind,file));
      attachments[kind] = kind === "photo" ? [...attachments[kind],...uploaded] : uploaded;
      control.value = "";
      renderAttachments(kind);
    }
    const result = await api(reportApi(programme,"save"),{revision,mode:selectedMode,fields:values,
      assets:Object.fromEntries(active.map(kind => [kind,attachments[kind].map(item => item.id)]))});
    revision = result.draft.revision;
    return result.draft;
  }

  function showReview(result) {
    wordDownload.hidden = !result.word;
    wordDownload.innerHTML = result.word ? `<a class="drive-link" href="${reportDocumentLink(programme,"draft","word",result.revision,true)}">Download Word draft</a>` : "";
    review.hidden = !result.preview;
    if (!result.preview) return;
    const preview = reportDocumentLink(programme,"draft","pdf",result.revision);
    review.hidden = false;
    review.innerHTML = `<h3>Review PDF before publishing</h3><div class="actions">
      <a class="drive-link" href="${preview}" target="_blank" rel="noopener">Open PDF preview</a>
      </div>
      <iframe class="report-pdf" title="Programme report PDF preview" src="${preview}"></iframe>
      <form id="publish-report-form">
        <label class="inline"><input type="checkbox" name="reviewed" required> I have reviewed this PDF and approve it for faculty.</label>
        ${report.drive?.connected && report.drive.folderLinked ? "<p>Publishing also copies the approved report files to the linked Google Drive folder.</p>" : ""}
        <div class="error" role="alert"></div><button type="submit" class="primary">Approve &amp; publish</button>
      </form>`;
    submit($("publish-report-form"),async data => {
      await api(reportApi(programme,"publish"),{revision:result.revision,reviewed:data.reviewed === "on"});
      notice("Programme report published.");
      await showProgrammeReport(programme);
    });
  }

  async function run(operation) {
    if (busy) return;
    busy = true;
    const errorBox = form.querySelector(".error");
    errorBox.textContent = "";
    hidePreview();
    saveButton.disabled = generateButton.disabled = wordButton.disabled = true;
    const busyButton = operation === "generate" ? generateButton : operation === "prepareword" ? wordButton : saveButton;
    const text = busyButton.textContent;
    try {
      busyButton.textContent = "Saving draft…";
      let result = await saveDraft();
      if (operation !== "save") {
        busyButton.textContent = operation === "generate" ? "Preparing PDF… this can take a few minutes" : "Preparing Word…";
        result = (await api(reportApi(programme,operation),{revision})).draft;
        revision = result.revision;
      }
      if (form.isConnected && dialog.open) {
        showReview(result);
        if (operation === "generate") review.scrollIntoView({block:"nearest"});
        if (operation === "prepareword") wordDownload.scrollIntoView({block:"nearest"});
        notice({generate:"PDF ready for review.",prepareword:"Word draft ready to download.",save:"Private draft saved."}[operation]);
      }
    } catch (error) {
      errorBox.textContent = error.message;
    } finally {
      busy = false;
      saveButton.disabled = generateButton.disabled = wordButton.disabled = false;
      busyButton.textContent = text;
    }
  }
  form.onsubmit = event => {event.preventDefault(); if (form.reportValidity()) run("save");};
  generateButton.onclick = () => {if (form.reportValidity()) run("generate");};
  wordButton.onclick = () => {if (form.reportValidity()) run("prepareword");};
  if (draft.preview || draft.word) showReview(draft);
}
