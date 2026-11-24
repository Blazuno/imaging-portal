// Resets an account to the default password (they must change it at next login).
// Run on the computer hosting the portal:
//
//   npm run reset-password -- akhan
//
// Restart the server afterwards so it picks up the change.
const auth = require('../auth');
const audit = require('../audit');

const username = String(process.argv[2] || '').trim().toLowerCase();
auth.loadUsers();
if (!username) {
  console.log(`Usage: npm run reset-password -- <username>\nAccounts: ${auth.listUsernames().join(', ')}`);
  process.exit(1);
}
if (!auth.resetPassword(username)) {
  console.error(`No account called "${username}". Accounts: ${auth.listUsernames().join(', ')}`);
  process.exit(1);
}
audit.log('password.reset', { user: 'host-computer', details: { account: username } });
console.log(`"${username}" now has the default password ("${auth.DEFAULT_PASSWORD}") and must change it at next login.`);
console.log('Restart the server for this to take effect.');
