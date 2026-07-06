// db/appSettings.js — shared helpers for the app_settings key-value store.
// Extracted so both routes/settings.js (admin CRUD UI) and routes/incidents.js
// (warning-duration lookups when recording an action) read the same defaults
// without duplicating the list.

function getDefaults() {
  return {
    // ── 1. Incident / Error repeat-frequency thresholds ───────────────────
    // Number of times an error_type repeats in a rolling window before warning
    'alert.incident.window_days':       30,    // rolling window (days)
    'alert.incident.table_monitoring':   3,    // Table Monitoring
    'alert.incident.table_error':        3,    // Table Error
    'alert.incident.payment_error':      2,    // Payment Error  (more serious)
    'alert.incident.serious_violation':  1,    // Serious Violation → immediate flag
    'alert.incident.procedure_violation':3,
    'alert.incident.attendance_admin':   3,    // Attendance/Admin
    'alert.incident.security_breach':    1,    // Security Breach → immediate
    'alert.incident.grooming':           3,    // Grooming
    'alert.incident.minor_error':        5,
    'alert.incident.other':              5,

    // ── 2. Sick Leave (SL) alert thresholds ──────────────────────────────
    'alert.sl.days_per_month':           2,    // ≥ X SL days in 1 calendar month → warn
    'alert.sl.days_rolling_90':          5,    // ≥ X SL days in any 90-day window → warn
    'alert.sl.occurrences_per_month':    2,    // ≥ X separate SL records in 1 month
    'alert.sl.consecutive_days':         3,    // ≥ X consecutive SL days without doc

    // ── 3. EOM (Employee of the Month) voting config ──────────────────────
    'eom.stars_per_voter':               1,    // votes each pit-man can cast per month
    'eom.max_winners_som':               1,    // Star of the Month count
    'eom.max_winners_eom':               1,    // EOM count (normally 1)
    'eom.vote_open_day':                 25,   // voting opens on day-of-month
    'eom.vote_close_day':                5,    // voting closes on day-of-month (next month)
    'eom.eligible_min_level':            1,    // min level eligible to be voted for
    'eom.eligible_max_level':            3,    // max level eligible to be voted for
    'eom.min_votes_to_qualify':          3,    // min votes needed to qualify for EOM

    // ── 4. Voting criteria weights (out of 100 total) ─────────────────────
    'eom.criteria.zero_incidents':       30,   // No incidents in the month (%)
    'eom.criteria.attendance':           20,   // Perfect attendance (%)
    'eom.criteria.customer_service':     20,   // Customer service (%)
    'eom.criteria.teamwork':             15,   // Teamwork & attitude (%)
    'eom.criteria.skills_improvement':   15,   // Skills improvement (%)

    // ── 5. Late-arrival alert ─────────────────────────────────────────────
    'alert.late.occurrences_per_month':  3,    // ≥ X Late records in 1 month → warn
    'alert.late.rolling_30':             3,

    // ── 6. Unexcused Absence ─────────────────────────────────────────────
    'alert.un.occurrences_per_month':    1,    // Any UN in a month → immediate warn

    // ── 7. Warning validity duration (days), by penalty tier ──────────────
    // How many days a warning created from a CCTV Report action stays
    // "in effect" (hiệu lực treo). While a warning is still active, taking
    // action on a new, similar CCTV Report for the same employee shows a
    // reminder banner so the reviewer can consider escalating — the reviewer
    // still manually picks the penalty and writes the remark themselves.
    // 0 = no expiry / not applicable (used for Termination, which ends
    // employment so there's no "next case" to escalate).
    'warning.duration.comment':          90,   // Comment
    'warning.duration.counseling1':      120,  // 1st Counseling
    'warning.duration.counseling2':      180,  // 2nd Counseling
    'warning.duration.verbal':           180,  // Verbal Warning
    'warning.duration.written':          270,  // Written Warning
    'warning.duration.final':            365,  // Final Written Warning
    'warning.duration.suspension':       365,  // Suspension
    'warning.duration.termination':      0,    // Termination — no expiry needed
  };
}

async function getSetting(db, key) {
  const row = await db('app_settings').where('key', key).first();
  if (row) return row.value;
  const d = getDefaults();
  return key in d ? String(d[key]) : null;
}

async function getSettingNumber(db, key, fallback = 0) {
  const v = await getSetting(db, key);
  const n = parseInt(v, 10);
  return isNaN(n) ? fallback : n;
}

async function setSetting(db, key, value) {
  const existing = await db('app_settings').where('key', key).first();
  if (existing) {
    await db('app_settings').where('key', key).update({ value: String(value), updated_at: new Date().toISOString() });
  } else {
    await db('app_settings').insert({ key, value: String(value), updated_at: new Date().toISOString() });
  }
}

module.exports = { getDefaults, getSetting, getSettingNumber, setSetting };
