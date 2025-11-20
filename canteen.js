/* app.js
   Refactored from single-file original:
   - separated DOM building from logic
   - deferred heavy workloads with small batches
   - kept functionality identical
*/

'use strict';

// --- Constants & simple helpers ---
const TODAY = () => new Date().toISOString().slice(0,10);
const LS_KEYS = { students: 'canteen_students_v1', nextId: 'canteen_nextid_v1', adminPin: 'canteen_pin_v1' };
const storageKeyForDate = d => `canteen_records_${d}`;
const QR_SIZE = 70;
const ZIP_QR_SIZE = 300;

// Elements
const mainPanel = document.getElementById('mainPanel');
const todayLabel = document.getElementById('todayLabel');
const summary = document.getElementById('summary');
const recentLog = document.getElementById('recentLog');
const ariaStatus = document.getElementById('ariaStatus');

todayLabel.textContent = TODAY();

// --- Storage helpers (LZ compressed) ---
function loadStudents(){
  try{
    const s = localStorage.getItem(LS_KEYS.students);
    if(!s) return [];
    try { return JSON.parse(LZString.decompressFromUTF16(s)); }
    catch(e){ return JSON.parse(s); }
  } catch(e){ console.error(e); return []; }
}
function saveStudents(list){ window._saveStudentsTimer && clearTimeout(window._saveStudentsTimer);
  window._saveStudentsTimer = setTimeout(()=> {
    try{
      localStorage.setItem(LS_KEYS.students, LZString.compressToUTF16(JSON.stringify(list)));
    }catch(e){
      localStorage.setItem(LS_KEYS.students, JSON.stringify(list));
    }
  }, 200);
}
function loadNextId(){ const n = parseInt(localStorage.getItem(LS_KEYS.nextId)||'0',10); return isNaN(n)?1:n; }
function saveNextId(n){ localStorage.setItem(LS_KEYS.nextId, String(n)); }
function loadRecords(date){ const raw = localStorage.getItem(storageKeyForDate(date)); return raw?JSON.parse(raw):{}; }
function saveRecords(date, records){ localStorage.setItem(storageKeyForDate(date), JSON.stringify(records)); }

// state
let students = loadStudents();
let nextId = loadNextId();
let records = loadRecords(TODAY());
let currentTab = 'manage';
let currentPage = 0;
let currentFilter = '';
let pageSize = 50;

// helpers
const makeStudentId = n => 'STU' + String(n).padStart(4,'0');
const findStudentById = id => students.find(s => s.id === id);
const escapeHtml = s => String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');

function updateSummary(){
  summary.innerHTML = `Students: <strong>${students.length}</strong><br>Today's claims: <strong>${Object.keys(records).length}</strong>`;
  const ids = Object.keys(records).sort((a,b)=> records[b].time.localeCompare(records[a].time));
  recentLog.innerHTML = ids.slice(0,40).map(id=>{
    const r = records[id];
    return `<div>${escapeHtml(r.name)} (${escapeHtml(r.standard)}) — <span class="small">${new Date(r.time).toLocaleTimeString()}</span></div>`;
  }).join('');
  ariaStatus.textContent = `Summary updated: ${students.length} students, ${Object.keys(records).length} claims today.`;
}

function persistAll(){
  saveStudents(students); saveNextId(nextId); saveRecords(TODAY(), records); updateSummary();
}

// --- QR helper (renders using qr lib into hidden DOM) ---
function generateQRDataURL(text, size=300){
  return new Promise((res, rej)=>{
    const tmp = document.createElement('div'); tmp.style.position='fixed'; tmp.style.left='-9999px'; tmp.style.top='-9999px';
    document.body.appendChild(tmp);
    try{ new QRCode(tmp, {text, width:size, height:size}); }
    catch(e){ document.body.removeChild(tmp); return rej(e); }
    setTimeout(()=>{
      const img = tmp.querySelector('img') || tmp.querySelector('canvas');
      if(!img){ document.body.removeChild(tmp); return rej('QR not generated'); }
      let dataUrl = (img.tagName.toLowerCase()==='img') ? img.src : img.toDataURL('image/png');
      document.body.removeChild(tmp);
      res(dataUrl);
    }, 80);
  });
}

// --- DOM creation helpers ---
function createStudentRowElement(s){
  const row = document.createElement('div');
  row.className = 'student-row';
  row.dataset.id = s.id;
  row.innerHTML = `
    <div class="qr-box" id="qrbox_${s.id}">
      <div class="small muted">QR</div>
    </div>
    <div class="meta">
      <div><strong>${escapeHtml(s.name)}</strong></div>
      <div class="small muted">${escapeHtml(s.standard)} — ${escapeHtml(s.id)}</div>
    </div>
    <div class="actions">
      <button class="secondary" data-action="download">Download QR</button>
      <button class="secondary" data-action="delete">Delete</button>
    </div>
  `;
  return row;
}

// --- Manage tab rendering with pagination and efficient reflow ---
function renderManage(){
  currentTab = 'manage';
  mainPanel.innerHTML = `
    <h3>Student Manager & QR Generation</h3>
    <p class="small">Add student (auto ID). Use search and page controls to navigate large lists.</p>

    <div class="controls">
      <input id="inpName" placeholder="Full name" style="flex:1">
      <input id="inpStd" placeholder="eg. 9A or 11" style="width:110px">
      <button id="btnAdd">Add student</button>
      <button id="btnBulkLoad" class="secondary">Import CSV</button>
      <button id="btnExportStudents" class="secondary">Export CSV</button>
      <button id="btnDownloadAllQRs" class="secondary">Download ALL QRs (ZIP)</button>
    </div>

    <div class="searchBox">
      <input id="searchInput" placeholder="Search by name, id, or standard" style="flex:1"/>
      <select id="pageSizeSelect">
        <option value="25">25 / page</option>
        <option value="50" selected>50 / page</option>
        <option value="100">100 / page</option>
      </select>
    </div>

    <hr/>
    <h4>Student list</h4>
    <div id="studentList" style="max-height:420px; overflow:auto; border-radius:6px; background:transparent; padding:6px"></div>

    <div class="pager">
      <button id="prevPage" class="secondary">◀ Prev</button>
      <div id="pageInfo" class="muted"></div>
      <button id="nextPage" class="secondary">Next ▶</button>
    </div>
  `;

  const inpName = document.getElementById('inpName');
  const inpStd = document.getElementById('inpStd');
  const btnAdd = document.getElementById('btnAdd');
  const btnBulkLoad = document.getElementById('btnBulkLoad');
  const btnExportStudents = document.getElementById('btnExportStudents');
  const btnDownloadAllQRs = document.getElementById('btnDownloadAllQRs');
  const studentList = document.getElementById('studentList');
  const prevPage = document.getElementById('prevPage');
  const nextPage = document.getElementById('nextPage');
  const pageInfo = document.getElementById('pageInfo');
  const searchInput = document.getElementById('searchInput');
  const pageSizeSelect = document.getElementById('pageSizeSelect');

  searchInput.value = currentFilter || '';
  pageSize = parseInt(pageSizeSelect.value,10) || 50;

  function filteredStudents(){
    const q = (searchInput.value||'').trim().toLowerCase();
    if(!q) return students;
    return students.filter(s=> (s.name||'').toLowerCase().includes(q) || (s.id||'').toLowerCase().includes(q) || (s.standard||'').toLowerCase().includes(q));
  }

  function renderPage(page){
    const all = filteredStudents();
    const ps = parseInt(pageSizeSelect.value,10) || pageSize;
    const totalPages = Math.max(1, Math.ceil(all.length / ps));
    currentPage = Math.min(Math.max(0, page), totalPages - 1);
    const start = currentPage * ps;
    const end = Math.min(all.length, start + ps);

    // Build fragment to minimize reflows
    const frag = document.createDocumentFragment();
    for(let i = start; i < end; i++){
      const s = all[i];
      const row = createStudentRowElement(s);
      frag.appendChild(row);
      // queue QR rendering with slight stagger (keeps UI responsive)
      setTimeout(()=> {
        const qrbox = document.getElementById('qrbox_'+s.id);
        if(qrbox){
          qrbox.innerHTML = '';
          try{ new QRCode(qrbox, {text: JSON.stringify({id:s.id,name:s.name,standard:s.standard}), width: QR_SIZE, height: QR_SIZE}); }
          catch(e){ qrbox.innerHTML = '<div class="small muted">QR err</div>'; }
        }
      }, (i-start) * 6);
    }
    studentList.innerHTML = '';
    studentList.appendChild(frag);

    pageInfo.textContent = `Page ${currentPage+1} / ${totalPages} — showing ${start+1}-${end} of ${all.length}`;
  }

  renderPage(currentPage || 0);

  // event delegation for list actions
  studentList.addEventListener('click', async (ev)=>{
    const btn = ev.target.closest('button');
    if(!btn) return;
    const row = ev.target.closest('.student-row');
    if(!row) return;
    const id = row.dataset.id;
    if(btn.dataset.action === 'download'){
      const s = findStudentById(id);
      if(!s){ alert('Student not found'); return; }
      try{
        const dataUrl = await generateQRDataURL(JSON.stringify({id:s.id,name:s.name,standard:s.standard}), ZIP_QR_SIZE);
        downloadDataUrl(dataUrl, `${s.id}_${safeFilename(s.name)}.png`);
      }catch(e){ alert('QR download failed'); console.error(e); }
    } else if(btn.dataset.action === 'delete'){
      if(!confirm('Delete this student?')) return;
      students = students.filter(x=>x.id !== id);
      persistAll();
      renderPage(currentPage);
    }
  });

  btnAdd.addEventListener('click', ()=>{
    const name = inpName.value.trim();
    const standard = inpStd.value.trim();
    if(!name){ alert('Enter name'); return; }
    const id = makeStudentId(nextId++);
    const s = { id, name, standard };
    students.push(s);
    saveNextId(nextId);
    saveStudents(students);
    renderPage(currentPage);
    inpName.value = ''; inpStd.value = '';
    ariaStatus.textContent = `Added student ${name} — ${id}`;
  });

  btnExportStudents.addEventListener('click', ()=>{
    if(students.length===0){ alert('No students'); return; }
    const csv = students.map(s=>`${s.id},${s.name},${s.standard}`).join('\n');
    downloadBlob(csv, 'students.csv', 'text/csv');
  });

  btnBulkLoad.addEventListener('click', ()=>{
    const ip = document.createElement('input'); ip.type='file'; ip.accept='.csv';
    ip.onchange = async e=>{
      const f = e.target.files[0]; if(!f) return; const txt = await f.text();
      const rows = txt.split(/\r?\n/).map(r=>r.trim()).filter(Boolean);
      let added=0;
      for(const r of rows){
        const p = r.split(',').map(x=>x.trim());
        if(p.length>=3 && /^STU\d+/i.test(p[0])){
          const id = p[0]; const name = p[1]; const std = p[2];
          if(!findStudentById(id)){ students.push({id,name,standard:std}); added++; }
        } else {
          const name = p[0]; const std = p[1] || '';
          if(name){ const id = makeStudentId(nextId++); students.push({id,name,standard:std}); added++; }
        }
      }
      saveNextId(nextId);
      saveStudents(students);
      renderPage(currentPage);
      alert(`Imported ${added} students`);
    };
    ip.click();
  });

  // Download all QR logic (batched + progress UI)
  btnDownloadAllQRs.addEventListener('click', async ()=>{
    if(students.length===0){ alert('No students'); return; }
    if(!confirm(`Generate QR PNGs for ${students.length} students into a zip?`)) return;

    const progressBox = document.createElement('div');
    progressBox.className = 'progress-box';
    progressBox.innerHTML = `Preparing ZIP...<div id="pb-line" style="margin-top:8px;font-size:13px;color:#111"></div>`;
    document.body.appendChild(progressBox);
    const line = progressBox.querySelector('#pb-line');

    const zip = new JSZip();
    const batchSize = 6;
    const delayBetween = 40;

    for(let i=0; i<students.length; i+=batchSize){
      const batch = students.slice(i, i+batchSize);
      line.textContent = `Generating ${Math.min(i+1, students.length)} - ${Math.min(i+batch.length, students.length)} of ${students.length}...`;
      const promises = batch.map(async s=>{
        const payload = JSON.stringify({id:s.id,name:s.name,standard:s.standard});
        try{
          const dataUrl = await generateQRDataURL(payload, ZIP_QR_SIZE);
          const blob = dataURLtoBlob(dataUrl);
          zip.file(`${s.id}_${safeFilename(s.name)}.png`, blob);
        }catch(e){
          console.error('QR gen failed for', s.id, e);
        }
      });
      await Promise.all(promises);
      await new Promise(r=>setTimeout(r, delayBetween));
    }

    line.textContent = 'Compressing ZIP...';
    try{
      const content = await zip.generateAsync({type:'blob'}, metadata => {
        line.textContent = `Compressing ZIP... ${Math.round(metadata.percent)}%`;
      });
      const name = `qr_all_${TODAY()}.zip`;
      const url = URL.createObjectURL(content);
      const a = document.createElement('a'); a.href = url; a.download = name; a.click();
      setTimeout(()=>{ URL.revokeObjectURL(url); }, 30000);
      line.textContent = '✅ ZIP ready — download started';
    }catch(e){
      console.error('ZIP generation failed', e);
      line.textContent = '❌ ZIP generation failed';
      alert('ZIP generation failed — see console for details');
    } finally {
      setTimeout(()=>progressBox.remove(), 3500);
    }
  });

  // search & paging
  searchInput.addEventListener('input', ()=>{
    currentFilter = searchInput.value;
    renderPage(0);
  });
  pageSizeSelect.addEventListener('change', ()=>{ renderPage(0); });
  prevPage.addEventListener('click', ()=>{ renderPage(currentPage-1); });
  nextPage.addEventListener('click', ()=>{ renderPage(currentPage+1); });
}

// --- Scanner tab ---
function renderScanner(){
  currentTab = 'scanner';
  mainPanel.innerHTML = `
    <h3>Scanner</h3>
    <p class="small">Use camera or upload image. Scans QR payloads encoded as JSON {id,name,standard}.</p>
    <label class="small"><input id="useCamera" type="checkbox" checked> Use camera</label>
    <video id="scannerVideo" autoplay muted playsinline></video>
    <div class="controls">
      <button id="startScan">Start</button>
      <button id="stopScan" class="secondary">Stop</button>
      <input id="imgUpload" type="file" accept="image/*" class="secondary">
      <button id="exportToday" class="secondary">Export today's CSV</button>
    </div>
    <hr/>
    <div id="scanResult"></div>
  `;

  const video = document.getElementById('scannerVideo');
  const canvas = document.getElementById('hiddenCanvas');
  const ctx = canvas.getContext('2d');
  let stream = null; let scanning=false;

  async function startCamera(){
    try{
      stream = await navigator.mediaDevices.getUserMedia({video:{facingMode:'environment'}});
      video.srcObject = stream; await video.play(); scanning=true; scanLoop();
    }catch(e){
      alert('Camera not available. Use image upload.'); console.error(e);
    }
  }
  function stopCamera(){ scanning=false; if(stream){ stream.getTracks().forEach(t=>t.stop()); stream=null; } video.pause(); video.srcObject=null; }

  async function scanLoop(){
    if(!scanning) return;
    if(video.readyState >= 2){
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      ctx.drawImage(video,0,0);
      const imgd = ctx.getImageData(0,0,canvas.width,canvas.height);
      const code = jsQR(imgd.data,imgd.width,imgd.height);
      if(code){ handlePayload(code.data); await new Promise(r=>setTimeout(r,900)); }
    }
    requestAnimationFrame(scanLoop);
  }

  document.getElementById('startScan').addEventListener('click', ()=>{ if(document.getElementById('useCamera').checked) startCamera(); else alert('Uncheck "Use camera" to use image upload or check camera permission'); });
  document.getElementById('stopScan').addEventListener('click', ()=>{ stopCamera(); });

  document.getElementById('imgUpload').addEventListener('change', async (e)=>{
    const f = e.target.files[0]; if(!f) return;
    const img = new Image();
    img.onload = ()=>{
      canvas.width=img.width; canvas.height=img.height; ctx.drawImage(img,0,0);
      const imgd = ctx.getImageData(0,0,canvas.width,canvas.height);
      const code = jsQR(imgd.data,imgd.width,imgd.height);
      if(code) handlePayload(code.data); else alert('No QR found');
    };
    img.src = URL.createObjectURL(f);
  });

  document.getElementById('exportToday').addEventListener('click', ()=>{
    const rows = [['id','name','standard','claimed','time']];
    for(const [id,r] of Object.entries(records)) rows.push([id, r.name, r.standard, r.claimed?1:0, r.time]);
    const csv = rows.map(r=>r.map(c=>`"${String(c).replace(/"/g,'""')}"`).join(',')).join('\n');
    downloadBlob(csv, `claims_${TODAY()}.csv`, 'text/csv');
  });

  function handlePayload(data){
    let p=null; try{ p = JSON.parse(data); }catch(e){ alert('Invalid QR payload'); return; }
    if(!p.id){ alert('QR missing id'); return; }
    const s = findStudentById(p.id) || {name:p.name||'Unknown', standard:p.standard||''};
    if(records[p.id] && records[p.id].claimed){
      showResult(`${s.name} — Already claimed today`, false);
    } else {
      records[p.id] = {claimed:true, time:new Date().toISOString(), name:s.name, standard:s.standard};
      saveRecords(TODAY(), records);
      updateSummary();
      showResult(`${s.name} — Claim recorded`, true);
    }
  }

  function showResult(msg, ok){
    const el = document.getElementById('scanResult'); el.innerHTML = `<div style="padding:10px;border-radius:8px;background:${ok?'#ecffef':'#fff0f0'}"><strong>${ok? '✔':'⚠'}</strong> ${escapeHtml(msg)}</div>`;
    updateSummary();
  }
}

// --- Admin tab ---
function renderAdmin(){
  currentTab = 'admin';
  mainPanel.innerHTML = `
    <h3>Admin</h3>
    <p class="small">Protected actions (PIN optional).</p>
    <label>Admin PIN <input id="pin" type="password" placeholder="set or enter pin"></label>
    <div class="controls" style="margin-top:8px">
      <button id="btnSetPin">Save PIN</button>
      <button id="btnResetDay" class="secondary">Reset today's claims</button>
      <button id="btnExportAll" class="secondary">Export ALL data (students + history)</button>
      <button id="btnImportData" class="secondary">Import students CSV</button>
      <button id="btnClearAll" class="danger secondary">Clear ALL data (danger)</button>
    </div>
    <hr/>
    <div class="small">Warning: Clearing deletes local data. Keep backups.</div>
  `;

  const pinInput = document.getElementById('pin');
  pinInput.value = localStorage.getItem(LS_KEYS.adminPin) || '';

  document.getElementById('btnSetPin').addEventListener('click', ()=>{
    const p = pinInput.value;
    if(!p){ localStorage.removeItem(LS_KEYS.adminPin); alert('PIN removed'); }
    else{ localStorage.setItem(LS_KEYS.adminPin, p); alert('PIN saved'); }
  });

  document.getElementById('btnResetDay').addEventListener('click', ()=>{
    const stored = localStorage.getItem(LS_KEYS.adminPin);
    if(stored){ const pin = prompt('Enter admin PIN'); if(pin !== stored){ alert('Wrong PIN'); return; } }
    if(confirm('Reset claims for today?')){ records = {}; saveRecords(TODAY(), records); updateSummary(); alert('Today reset.'); }
  });

  document.getElementById('btnExportAll').addEventListener('click', ()=>{
    const payload = { students, nextId, allRecords: gatherAllRecords() };
    const blob = new Blob([JSON.stringify(payload, null, 2)], {type:'application/json'});
    downloadBlob(blob, `canteen_backup_${TODAY()}.json`);
  });

  document.getElementById('btnImportData').addEventListener('click', ()=>{
    const ip = document.createElement('input'); ip.type='file'; ip.accept='.csv';
    ip.onchange = async e=>{
      const f = e.target.files[0]; if(!f) return; const txt = await f.text();
      const rows = txt.split(/\r?\n/).map(r=>r.trim()).filter(Boolean);
      let added=0;
      for(const r of rows){ const parts = r.split(','); if(parts.length>=2){ const name = parts[0].trim(); const std = (parts[1]||'').trim(); const id = makeStudentId(nextId++); students.push({id,name,standard:std}); added++; } }
      saveNextId(nextId); saveStudents(students); alert(`Added ${added} students`);
    };
    ip.click();
  });

  document.getElementById('btnClearAll').addEventListener('click', ()=>{
    if(!confirm('Clear ALL local data including students and history? This cannot be undone.')) return;
    localStorage.clear(); students = []; nextId = 1; records = {}; persistAll(); renderAdmin(); alert('All cleared');
  });
}

function gatherAllRecords(){ const out={}; for(const k in localStorage){ if(k.startsWith('canteen_records_')){ try{ out[k] = JSON.parse(localStorage.getItem(k)); }catch(e){ out[k] = {}; } } } return out; }

// --- Utility downloads ---
function dataURLtoBlob(dataurl){ const arr = dataurl.split(','), mime = arr[0].match(/:(.*?);/)[1], bstr = atob(arr[1]), n = bstr.length, u8arr = new Uint8Array(n); for(let i=0;i<n;i++) u8arr[i]=bstr.charCodeAt(i); return new Blob([u8arr], {type:mime}); }
function downloadDataUrl(dataUrl, filename){ const a = document.createElement('a'); a.href = dataUrl; a.download = filename; a.click(); }
function downloadBlob(blob, filename, type){ if(typeof blob === 'string'){ blob = new Blob([blob], {type: type || 'application/octet-stream'}); } const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = url; a.download = filename; a.click(); URL.revokeObjectURL(url); }
function safeFilename(s){ return String(s||'').replace(/[^a-z0-9\-_.]/ig,'_').slice(0,60); }

// --- tab switcher ---
function switchTab(tab){
  currentTab = tab;
  document.querySelectorAll('.tab').forEach(b=>b.classList.toggle('active', b.dataset.tab===tab));
  if(tab==='manage') renderManage();
  else if(tab==='scanner') renderScanner();
  else if(tab==='admin') renderAdmin();
}
document.querySelectorAll('.tab').forEach(b=>b.addEventListener('click', ()=>switchTab(b.dataset.tab)));

// --- init ---
persistAll();
switchTab('manage');
updateSummary();

// expose for debug
window._canteen = { students, records, persistAll };
