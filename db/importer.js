// db/importer.js — async version using knex
//
// Supports two input shapes:
//  1. Single-purpose files (legacy): type detected from FILENAME
//     (Employee / CCTV / Warning / Attendance / Mentor).
//  2. Consolidated multi-sheet workbook (e.g. data_excel.xlsx): type detected
//     per SHEET NAME. Known sheets are each routed to their own importer;
//     unknown sheets are reported as skipped.
const XLSX = require('xlsx');
const path = require('path');
const { getDb } = require('./init');

function excelDate(val) {
  if (!val) return null;
  if (typeof val === 'string' && val.match(/^\d{4}-\d{2}-\d{2}/)) return val.slice(0,10);
  if (val instanceof Date) return val.toISOString().slice(0,10);
  const n = parseFloat(val);
  if (!isNaN(n) && n > 1000) {
    const d = new Date(Math.round((n-25569)*86400*1000));
    return d.toISOString().slice(0,10);
  }
  return String(val).slice(0,10)||null;
}

function padId(val) {
  if (!val && val !== 0) return null;
  const digits = String(val).trim().replace(/\D/g,'');
  if (!digits) return null;
  return digits.padStart(5,'0');
}

// "--", empty, whitespace → null helpers for optional date-ish columns
function cleanDate(val) {
  if (val === null || val === undefined) return null;
  const s = String(val).trim();
  if (!s || s === '--') return null;
  return excelDate(val);
}

function detectTypeFromName(name) {
  const f = String(name).toLowerCase();
  if (f.includes('employee')||f.includes('staff'))       return 'employee';
  if (f.includes('warning'))                             return 'warning';
  if (f.includes('cctv')||f.includes('daily'))           return 'cctv';
  if (f.includes('attendance'))                          return 'attendance';
  if (f.includes('mentor'))                              return 'mentor';
  if (f.includes('transaction'))                         return 'work_history';
  if (f.includes('exposure'))                            return 'exposure';
  return 'unknown';
}
// Backwards-compatible export name
function detectType(filename) { return detectTypeFromName(filename); }

const ROW_IMPORTERS = {
  employee:     importEmployeeRows,
  cctv:         importCCTVRows,
  warning:      importWarningRows,
  attendance:   importAttendanceRows,
  mentor:       importMentorRows,
  work_history: importWorkHistoryRows,
  exposure:     importExposureRows,
};

async function importFile(filePath, userId) {
  const filename = path.basename(filePath);
  const wb = XLSX.readFile(filePath, { cellDates: true });
  const db = getDb();

  // Map every sheet to a known type (by sheet name)
  const sheetTypes = wb.SheetNames.map(sn => ({ sheet: sn, type: detectTypeFromName(sn) }));
  const known = sheetTypes.filter(s => s.type !== 'unknown');

  // ── Multi-sheet consolidated workbook ──────────────────────────────────────
  // If more than one sheet is recognizable by name, import each known sheet.
  if (known.length > 1) {
    // Employees must land first so FK-ish references (mentor, work history) resolve
    const ORDER = ['employee','work_history','cctv','warning','attendance','mentor','exposure'];
    known.sort((a,b) => ORDER.indexOf(a.type) - ORDER.indexOf(b.type));

    const details = [];
    let totalAdded = 0, totalSkipped = 0;
    for (const { sheet, type } of known) {
      const rows = XLSX.utils.sheet_to_json(wb.Sheets[sheet], { defval:'' });
      const label = `${filename} [${sheet}]`;
      try {
        const r = await ROW_IMPORTERS[type](db, rows, label, userId);
        await logImport(db, label, type, r.added, r.skipped, 'ok', null, userId);
        details.push({ sheet, type, added: r.added, skipped: r.skipped });
        totalAdded += r.added; totalSkipped += r.skipped;
      } catch (e) {
        await logImport(db, label, type, 0, 0, 'error', e.message, userId);
        details.push({ sheet, type, error: e.message });
      }
    }
    const ignored = sheetTypes.filter(s => s.type === 'unknown').map(s => s.sheet);
    return { ok:true, type:'workbook', added: totalAdded, skipped: totalSkipped, details, ignored_sheets: ignored };
  }

  // ── Single-purpose file (legacy path) ──────────────────────────────────────
  let type = detectTypeFromName(filename);
  if (type === 'unknown' && known.length === 1) type = known[0].type; // fall back to sheet name
  if (type === 'unknown') {
    return { ok:false, error:`Cannot detect type from "${filename}". Include CCTV, Employee, Warning, Attendance, Transaction, or Mentor in the file or sheet name.` };
  }
  const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval:'' });
  const r = await ROW_IMPORTERS[type](db, rows, filename, userId);
  await logImport(db, filename, type, r.added, r.skipped, 'ok', null, userId);
  return { ok:true, type, added: r.added, skipped: r.skipped };
}

// ═══════════════ EMPLOYEES ═══════════════
// Handles both the legacy EmployeeInfoReport export and the "Employee Info"
// sheet of the consolidated workbook (extra columns: Mentor id, Promotion Date,
// ADUser). Optional columns only touch the DB when present in the source file,
// so importing an older file never wipes newer fields.
async function importEmployeeRows(db, rows, sourceLabel, userId) {
  let added=0, skipped=0;
  const headers = rows.length ? Object.keys(rows[0]) : [];
  const has = h => headers.includes(h);

  for (const r of rows) {
    const id = padId(r['EmployeeID']||r['Employee ID']||r['ID']||'');
    if (!id) { skipped++; continue; }
    const lwd = r['Last Working Date'];
    const isInactive = lwd && String(lwd).trim() && String(lwd).trim()!=='--';
    const rec = {
      id, name: String(r['Full Name']||r['Name']||'').trim(),
      position: String(r['Position']||'').trim(),
      level: String(r['Level Name']||r['Level']||'').trim(),
      email: String(r['Email']||'').trim(),
      phone: String(r['Mobile Phone']||r['Phone']||'').trim(),
      hire_date: excelDate(r['Hire Date']),
      last_work_date: isInactive ? excelDate(lwd) : null,
      status: isInactive ? 'Inactive' : 'Active',
      reward: String(r['Reward']||'').trim(),
      pickup_point: String(r['Pickup Point']||'').trim(),
      updated_at: new Date().toISOString(),
    };
    const mergeCols = ['name','position','level','email','phone','hire_date','last_work_date','status','reward','pickup_point','updated_at'];

    // Legacy-only columns
    if (has('Game Skills'))         { rec.game_skills = String(r['Game Skills']||'').trim(); mergeCols.push('game_skills'); }
    if (has('Professional Level'))  { rec.professional_level = String(r['Professional Level']||'').trim(); mergeCols.push('professional_level'); }
    // Consolidated-workbook columns
    if (has('Mentor id') || has('Mentor ID')) {
      rec.mentor = padId(r['Mentor id']||r['Mentor ID']||'');
      mergeCols.push('mentor');
    }
    if (has('Promotion Date')) { rec.promotion_date = cleanDate(r['Promotion Date']); mergeCols.push('promotion_date'); }
    if (has('ADUser') || has('AD User')) { rec.ad_user = String(r['ADUser']||r['AD User']||'').trim(); mergeCols.push('ad_user'); }

    await db('employees').insert(rec).onConflict('id').merge(mergeCols);
    added++;
  }
  return { added, skipped };
}

// ═══════════════ WORK HISTORY ("TG Transactions" sheet) ═══════════════
// Columns: ID, Action Change, Effective Date, Position, Department
// Re-import safe: rows are unique on (employee_id, effective_date,
// action_change, position, department) — duplicates get skipped.
async function importWorkHistoryRows(db, rows, sourceLabel, userId) {
  let added=0, skipped=0;
  for (const r of rows) {
    const empId = padId(r['ID']||r['EmployeeID']||r['Employee ID']||'');
    const effDate = cleanDate(r['Effective Date']||r['Date']||'');
    if (!empId || !effDate) { skipped++; continue; }
    const rec = {
      employee_id:   empId,
      action_change: String(r['Action Change']||r['Action']||'').trim(),
      effective_date: effDate,
      position:      String(r['Position']||'').trim(),
      department:    String(r['Department']||'').trim(),
      source_file:   sourceLabel,
    };
    const exists = await db('work_history').where({
      employee_id: rec.employee_id, effective_date: rec.effective_date,
      action_change: rec.action_change, position: rec.position, department: rec.department,
    }).first();
    if (exists) { skipped++; continue; }
    await db('work_history').insert(rec);
    added++;
  }
  return { added, skipped };
}

// ═══════════════ CCTV / INCIDENTS ═══════════════
async function importCCTVRows(db, rows, sourceLabel, userId) {
  let added=0, skipped=0;
  for (const r of rows) {
    const incNo = String(r['Incident File Number']||r['Incident No']||'').trim();
    const empId = padId(r['EmployeeID']||r['Employee ID']||'');
    const gDate = excelDate(r['Gaming Date']||r['Date']||'');
    if (!empId && !incNo) { skipped++; continue; }
    // Check duplicate
    if (incNo && empId && gDate) {
      const exists = await db('incidents').where({incident_no:incNo,employee_id:empId,gaming_date:gDate}).first();
      if (exists) { skipped++; continue; }
    }
    const id = `INC-${Date.now()}-${Math.random().toString(36).slice(2,6)}`;
    await db('incidents').insert({
      id, gaming_date:gDate, incident_no:incNo,
      specific: String(r['Specific']||'').trim(),
      pos: String(r['POS']||'').trim(), employee_id:empId,
      nick_name: String(r['Nick Name']||r['Nickname']||'').trim(),
      narrative: String(r['Narrative']||'').trim(),
      location: String(r['Location']||'').trim(),
      sublocation: String(r['Sublocation']||r['Sub Location']||'').trim(),
      action_taken: String(r['Action Taken']||'').trim(),
      by_id: String(r['By (ID)']||r['By ID']||'').trim(),
      mgr_remark: String(r['MGR Remark']||r['Manager Remark']||'').trim(),
      incident_type: String(r['Incident Type']||'').trim(),
      status:'Pending', source_file:sourceLabel,
    }).onConflict('id').ignore();
    added++;
  }
  return { added, skipped };
}

// ═══════════════ WARNINGS ═══════════════
async function importWarningRows(db, rows, sourceLabel, userId) {
  let added=0, skipped=0;
  for (const r of rows) {
    const empId = padId(r['EmployeeID']||r['Employee ID']||'');
    if (!empId) { skipped++; continue; }
    const id = `WRN-${Date.now()}-${Math.random().toString(36).slice(2,6)}`;
    await db('warnings').insert({
      id, employee_id:empId,
      employee_name: String(r['EmployeeName']||r['Employee Name']||'').trim(),
      warning_ref: String(r['WarningID']||r['Warning ID']||'').trim(),
      subject: String(r['SubjectName']||r['Subject']||'').trim(),
      location: String(r['Location']||'').trim(),
      memo: String(r['Memo']||'').trim(),
      created_by: String(r['CreatedBy']||r['Created By']||'').trim(),
      created_date: excelDate(r['CreatedDate']||r['Created Date']||''),
    }).onConflict('id').ignore();
    added++;
  }
  return { added, skipped };
}

// ═══════════════ ATTENDANCE ═══════════════
async function importAttendanceRows(db, rows, sourceLabel, userId) {
  let added = 0, skipped = 0;
  for (const r of rows) {
    const empId = padId(r['ID'] || '');
    const attType = String(r['Att. Type'] || r['Att Type'] || '').trim();
    if (!attType) { skipped++; continue; }
    const noticeDateRaw = r['Notice Date'];
    let noticeDate = null;
    if (noticeDateRaw instanceof Date) noticeDate = noticeDateRaw.toISOString();
    else if (noticeDateRaw) noticeDate = String(noticeDateRaw);
    const daysVal = r['Days'];
    const days = (daysVal === '' || daysVal == null) ? null : parseFloat(daysVal);
    // Dedup: same employee + type + start date + days + reason = same record.
    // Makes re-importing the consolidated workbook idempotent.
    const startDate = excelDate(r['Start Date'] || '');
    const reason = String(r['Reason'] || '').trim();
    const dup = await db('attendance_log').where({
      employee_id: empId, att_type: attType, start_date: startDate, reason,
    }).first();
    if (dup) { skipped++; continue; }
    await db('attendance_log').insert({
      notice_date:     noticeDate,
      position:        String(r['Position'] || '').trim(),
      name:            String(r['Name'] || '').trim(),
      employee_id:     empId,
      shift:           String(r['Shift'] || '').trim(),
      att_type:        attType,
      start_date:      startDate,
      end_date:        excelDate(r['End Date'] || '') || null,
      days,
      reason,
      document_type:   String(r['Document Type'] || '').trim(),
      mgr_acknowledge: String(r['Mgr Acknowledge'] || '').trim(),
      source_file:     sourceLabel,
    });
    added++;
  }
  return { added, skipped };
}

// ═══════════════ MENTOR GROUP ═══════════════
// MENTOR_GROUP.xlsx columns: id, name, pos, mentor (nickname, ignored), mentor_id
// Sets employees.mentor = mentor_id for each matching employee already in the DB.
async function importMentorRows(db, rows, sourceLabel, userId) {
  let added=0, skipped=0;
  const assignments = new Map(); // empId -> mentorId, dedupe + last-value-wins

  for (const r of rows) {
    const empId    = padId(r['id']||r['ID']||r['EmployeeID']||r['Employee ID']||'');
    const mentorId = padId(r['mentor_id']||r['Mentor ID']||r['MentorID']||r['mentor id']||'');
    if (!empId || !mentorId) { skipped++; continue; }
    assignments.set(empId, mentorId);
  }

  for (const [empId, mentorId] of assignments) {
    const n = await db('employees').where('id', empId).update({ mentor: mentorId, updated_at: new Date().toISOString() });
    if (n > 0) added++; else skipped++;
  }
  return { added, skipped };
}

// ═══════════════ EXPOSURE ═══════════════
// Monthly upload: Employee ID, Function (SUP/DLR), Game (GameX), Game_Date —
// one row per employee per game per day they were rostered on. Every row is
// an ADDITIVE record — re-importing does not overwrite anything, it just
// adds more rows. Guard against re-importing the same day twice by skipping
// rows that exactly match an existing (employee, game, function, date) tuple
// — the natural real-world key, regardless of which file it came from.
async function importExposureRows(db, rows, sourceLabel, userId) {
  let added = 0, skipped = 0;
  for (const r of rows) {
    const empId = padId(r['EmployeeID'] || r['Employee ID'] || r['ID'] || '');
    const game  = String(r['GameX'] || r['Game'] || r['Game Name'] || '').trim();
    const func  = String(r['Function'] || r['Role'] || '').trim();
    const date  = excelDate(r['Game_Date'] || r['Date'] || '');
    if (!empId || !game || !date) { skipped++; continue; }

    const dup = await db('exposure_time').where({
      employee_id: empId, game_name: game, function: func, exposure_date: date,
    }).first();
    if (dup) { skipped++; continue; }

    await db('exposure_time').insert({
      employee_id: empId, game_name: game, function: func, exposure_date: date,
      source_file: sourceLabel, created_by: userId || null,
    });
    added++;
  }
  return { added, skipped };
}

async function logImport(db, filename, type, added, skipped, status, error, userId) {
  await db('import_log').insert({ filename, file_type:type, rows_added:added, rows_skip:skipped, status, error:error||null, imported_by:userId||null });
}

module.exports = { importFile, detectType };
