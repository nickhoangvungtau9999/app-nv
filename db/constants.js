// db/constants.js
// Central place for the rank ladder + HR conduct framework lists.
// Position -> numeric Level comes from EmployeeInfoReport ("Level Name" column).
// We keep our own canonical map here so behavior doesn't depend on whatever
// raw number happens to be in an imported Excel file (Excel is used as a
// fallback only — see resolveLevel()).

const POSITION_LEVELS = {
  // Level 1 — Dealer
  'Dealer': 1,
  'Junior Dealer': 1,

  // Level 2 — Supervisor / Dealer Inspector
  'Dealer Inspector': 2,
  'Table Games Admin': 2,
  'Gaming Technical Supervisor': 2,
  'Floor Supervisor': 2,
  'Executive Assistant to CCO': 2,

  // Level 3 — Floater
  'Floater': 3,

  // Level 4 — PM / PM Lead / Training Manager
  'PIT Manager': 4,
  'Senior PIT Manager': 4,
  'Table Games Training Manager': 4,

  // Level 5 — SM (Casino Shift Manager)
  'Casino Shift Manager': 5,

  // Level 6 — SSM (Casino Senior Shift Manager)
  'Casino Senior Shift Manager': 6,

  // Level 7+ — Director / VP / CCO
  'Director of Casino Operations': 7,
  'Vice President of Casino Operations': 8,
  'Vice President of Casino Operations - Table Games': 8,
  'Chief Casino Officer': 9,
};

// Minimum rank level eligible to get a login (Floater and above).
const MIN_LOGIN_LEVEL = 3;

// EOM (Employee of the Month) is only for rank-and-file levels 1-3
// (Dealer, Dealer Inspector, Floor Supervisor/Floater) — Floater and above are
// managers and run the vote, not eligible to be voted for.
const EOM_MAX_VOTABLE_LEVEL = 3;

// PIT Manager and above (level 4+) — used as the minimum rank to act as a
// mentor (My Group feature).
const MIN_MENTOR_LEVEL = 4;

// Casino Shift Manager and above (level 5+) — minimum rank allowed to
// add/edit/delete/import records on the Training, Awards, Couple List and
// Exposure Time tabs. Everyone below is read-only there. Admins always pass.
const MIN_TAB_MANAGE_LEVEL = 5;

// Resolve a numeric level for an employee row. Prefers the canonical map by
// Position name; falls back to the employee's stored `level` column if the
// position isn't recognized (e.g. a new/unlisted title), then to 0.
function resolveLevel(employee) {
  if (!employee) return 0;
  if (employee.position && POSITION_LEVELS[employee.position] !== undefined) {
    return POSITION_LEVELS[employee.position];
  }
  const n = parseInt(employee.level, 10);
  return isNaN(n) ? 0 : n;
}

const ERROR_TYPES = [
  'Table Monitoring',
  'Table Error',
  'Payment Error',
  'Serious Violation',
  'Procedure Violation',
  'Attendance/Administration',
  'Security Breach',
  'Fail to Follow Grooming Standard',
  'Minor Error',
  'Other',
];

// Ordered from least to most severe — index = severity rank.
const PENALTIES = [
  'None',
  'Spoken',
  'Comment',
  '1st Counseling',
  '2nd Counseling',
  'Verbal Warning',
  'Written Warning',
  'Final Written Warning',
  'Suspension',
  'Termination',
];

const PENALTY_RANK = PENALTIES.reduce((m, p, i) => { m[p] = i; return m; }, {});

// None và Spoken là nhắc nhở miệng — KHÔNG tính là warning.
// Comment trở lên (Comment, 1st/2nd Counseling, Verbal Warning, Written
// Warning, Final Written Warning, Suspension, Termination) — tính là warning,
// đẩy vào tab Warnings.
const WARNING_THRESHOLD_RANK = PENALTY_RANK['Comment'];

function penaltyCreatesWarning(penalty) {
  const rank = PENALTY_RANK[penalty];
  return rank !== undefined && rank >= WARNING_THRESHOLD_RANK;
}

// Mỗi mức penalty (từ Comment trở lên) map sang 1 key trong app_settings —
// dùng để tra "số ngày hiệu lực treo" của warning tạo ra từ penalty đó.
// Xem db/appSettings.js (getDefaults) cho giá trị mặc định của từng key.
const PENALTY_DURATION_KEYS = {
  'Comment':               'warning.duration.comment',
  '1st Counseling':        'warning.duration.counseling1',
  '2nd Counseling':        'warning.duration.counseling2',
  'Verbal Warning':        'warning.duration.verbal',
  'Written Warning':       'warning.duration.written',
  'Final Written Warning': 'warning.duration.final',
  'Suspension':            'warning.duration.suspension',
  'Termination':           'warning.duration.termination',
};

// Performance evaluation checklist — quick-pick criteria for the employee
// "Performance" tab. This is a separate, qualitative coaching/feedback layer
// (click-to-select) distinct from the formal Incident / Violation / Warning
// system above, which logs actual disciplinary events with error_type +
// penalty. Grouped by category, split into positive and negative criteria,
// tailored to Table Games dealing/inspecting work.
const PERFORMANCE_CRITERIA = {
  positive: [
    {
      category: 'Game Operation & Technical Skills',
      items: [
        'Deals/spins accurately per game rules',
        'Strong knowledge of table game procedures (BJ, Baccarat, Roulette, Sic Bo)',
        'Maintains correct, consistent game pace',
        'Handles chips and payouts precisely',
        'Rarely makes dealing or calculation errors',
        'Clean, professional hand mechanics',
        'Follows opening/closing table procedures correctly',
        'Smooth shuffle/deal technique, minimal downtime',
        'Quickly spots irregular or late bets',
        'Stays accurate and composed during high-volume play',
      ],
    },
    {
      category: 'Game Protection & Risk Control',
      items: [
        'Detects suspicious player behavior early',
        'Helps prevent cheating and collusion attempts',
        'Protects cards/chips from manipulation',
        'Calls supervisor promptly when needed',
        'Maintains full awareness of table activity',
        'Handles disputes calmly and correctly',
        'Coordinates well with CCTV/surveillance',
        'Ensures all bets are placed before dealing',
        'Controls late bets effectively',
        'Follows AML and gaming compliance rules',
      ],
    },
    {
      category: 'Customer Service (Players)',
      items: [
        'Friendly, professional attitude with players',
        'Greets players proactively',
        'Keeps positive energy at the table',
        'Stays calm with difficult players',
        'Explains rules clearly to players',
        'Stays neutral, no favoritism',
        'Engages players appropriately',
        'Avoids arguments with players',
        'Maintains a polite tone at all times',
        'Enhances the overall player experience',
      ],
    },
    {
      category: 'Teamwork & Communication',
      items: [
        'Communicates clearly with inspectors/supervisors',
        'Responds quickly to instructions',
        'Supports teammates during busy hours',
        'Reports issues accurately and promptly',
        'Smooth handover between shifts',
        'Cooperates well within the pit team',
        'Keeps communication concise and professional',
        'Escalates issues through proper channels',
        'Follows the chain of command',
        'Gives clear, timely game-related updates',
      ],
    },
    {
      category: 'Discipline & Professionalism',
      items: [
        'Arrives on time, ready for shift',
        'Proper grooming and uniform standards',
        'Never leaves the table unattended',
        'Strictly follows SOP',
        'Stays focused throughout the shift',
        'Avoids unnecessary talking on the floor',
        'Keeps the table clean and organized',
        'Follows break schedule properly',
        'Maintains integrity at all times',
        'Consistently meets performance standards',
      ],
    },
  ],
  negative: [
    {
      category: 'Operational Errors',
      items: [
        'Incorrect dealing or payout',
        'Slow game pace, affects table revenue',
        'Frequent calculation mistakes',
        'Mismanages chip tray/float',
        'Skips or rushes dealing procedures',
        'Incorrect game opening/closing',
        'Poor card-handling technique',
        'Misses irregular or late bets',
        'Fails to control late betting',
        'Inconsistent, uneven game flow',
      ],
    },
    {
      category: 'Game Protection Risks',
      items: [
        'Fails to detect cheating attempts',
        'Allows unauthorized player actions at table',
        'Weak table control/awareness',
        "Doesn't call supervisor when required",
        'Poor surveillance/CCTV awareness',
        'Exposes cards/chips improperly',
        'Ignores suspicious player behavior',
        'Violates game protection procedures',
        'Mishandles player disputes',
        'Breaks AML/compliance procedures',
      ],
    },
    {
      category: 'Poor Customer Service',
      items: [
        'Rude or unfriendly toward players',
        'Argues with players',
        'Shows bias/favoritism toward players',
        'Fails to greet players',
        'Poor communication with guests',
        'Visibly frustrated or impatient',
        'Ignores reasonable player requests',
        'Uses inappropriate language',
        'Disengaged, low energy at the table',
        'Damages the player experience',
      ],
    },
    {
      category: 'Communication Issues',
      items: [
        'Fails to report incidents',
        'Gives incorrect information',
        'Poor coordination with the team',
        'Disrespectful toward supervisors',
        'Talks excessively during the game',
        'Miscommunicates table/game status',
        'Delays escalating issues',
        'Causes confusion at the table',
        "Doesn't follow instructions",
        'Breaks communication protocol',
      ],
    },
    {
      category: 'Discipline & Compliance Violations',
      items: [
        'Late arrival / absenteeism',
        'Leaves the table without permission',
        'Incorrect uniform or grooming',
        'Violates SOP',
        'Careless behavior during shift',
        'Accepts tips improperly',
        'Breaches confidentiality',
        'Collusion or dishonest behavior',
        'Causes financial loss to the casino',
        'Damages casino reputation',
      ],
    },
  ],
};

// Couple List — relationship types offered on the employee profile's
// "Couple List" tab (conflict-of-interest / floor-assignment awareness).
const RELATIONSHIP_TYPES = [
  'Vợ/chồng',
  'Người yêu',
  'Anh/chị/em',
  'Bạn thân',
  'Người thân khác',
  'Khác',
];

module.exports = {
  POSITION_LEVELS,
  MIN_LOGIN_LEVEL,
  EOM_MAX_VOTABLE_LEVEL,
  MIN_MENTOR_LEVEL,
  MIN_TAB_MANAGE_LEVEL,
  resolveLevel,
  ERROR_TYPES,
  PENALTIES,
  PENALTY_RANK,
  penaltyCreatesWarning,
  PENALTY_DURATION_KEYS,
  PERFORMANCE_CRITERIA,
  RELATIONSHIP_TYPES,
};
