// Creates the DB (if missing) and inserts seeded users + a demo shared document.
// Seeding also happens automatically on server start; this script is for convenience.
const { openDb, SEED_USERS } = require('./db');

openDb();
console.log('Seeded accounts:');
for (const u of SEED_USERS) console.log(`  ${u.email} / ${u.password}`);
