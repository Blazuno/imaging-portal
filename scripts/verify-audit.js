// Checks that the audit log hasn't been edited or had entries removed.
//   npm run verify-audit
const audit = require('../audit');

const result = audit.verify();
if (result.ok) {
  console.log(`Audit log OK: ${result.entries} entries, nothing changed or removed.`);
  console.log(`Files: ${audit.AUDIT_DIR}`);
} else {
  console.error(`AUDIT LOG PROBLEM after ${result.entries} good entries: ${result.problem}`);
  process.exit(1);
}
