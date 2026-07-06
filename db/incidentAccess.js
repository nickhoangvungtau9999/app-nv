// db/incidentAccess.js
// Logic to figure out, for each incident_no, which employees are involved
// and who among them holds the highest rank. This is no longer used to
// restrict who can SEE an incident (everyone sees all incidents) — it's kept
// to tag each case with its highest-ranked employee for UI display purposes.

const { resolveLevel } = require('./constants');

/**
 * Returns a map: incident_no -> { topLevel, topEmployeeIds: Set<string>, employeeIds: Set<string> }
 * `rows` must be incidents rows (each with employee_id, incident_no).
 * `employeesById` is a map employee_id -> employee row (for position/level lookup).
 */
function buildIncidentGroups(rows, employeesById) {
  const groups = {};
  for (const r of rows) {
    if (!r.incident_no) continue;
    if (!groups[r.incident_no]) {
      groups[r.incident_no] = { topLevel: -1, topEmployeeIds: new Set(), employeeIds: new Set() };
    }
    const g = groups[r.incident_no];
    if (r.employee_id) {
      g.employeeIds.add(r.employee_id);
      const emp = employeesById[r.employee_id];
      const level = resolveLevel(emp);
      if (level > g.topLevel) {
        g.topLevel = level;
        g.topEmployeeIds = new Set([r.employee_id]);
      } else if (level === g.topLevel) {
        g.topEmployeeIds.add(r.employee_id);
      }
    }
  }
  return groups;
}

/**
 * Given a logged-in user's employee_id, returns the Set of incident_no
 * values they are allowed to see (i.e. they are among the top-rank
 * employees in that incident group). Admins should bypass this entirely.
 */
async function getVisibleIncidentNos(db, userEmployeeId) {
  if (!userEmployeeId) return new Set();
  const allRows = await db('incidents').select('incident_no', 'employee_id').whereNotNull('incident_no');
  const empIds = [...new Set(allRows.map(r => r.employee_id).filter(Boolean))];
  const employees = empIds.length
    ? await db('employees').whereIn('id', empIds).select('id', 'position', 'level')
    : [];
  const employeesById = {};
  for (const e of employees) employeesById[e.id] = e;

  const groups = buildIncidentGroups(allRows, employeesById);
  const visible = new Set();
  for (const [incNo, g] of Object.entries(groups)) {
    if (g.topEmployeeIds.has(userEmployeeId)) visible.add(incNo);
  }
  return visible;
}

module.exports = { buildIncidentGroups, getVisibleIncidentNos };
