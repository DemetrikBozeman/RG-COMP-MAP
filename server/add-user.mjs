// Adds or updates an RG Maps user:  node server/add-user.mjs someone@rgbuyshomes.com
// The password is read from stdin (or RG_MAPS_NEW_PASSWORD) and stored only as an scrypt hash
// in server/users.json (git-ignored) or RG_MAPS_USERS_FILE.
// With --print, nothing is written: it prints one `email:scrypt$…` entry for the RG_MAPS_USERS
// setting on the host (comma-separate several entries).
import fs from 'node:fs';
import readline from 'node:readline';
import { hashPassword } from './auth.mjs';

const args = process.argv.slice(2);
const printOnly = args.includes('--print');
const email = (args.find((a) => !a.startsWith('--')) ?? '').trim().toLowerCase();
if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
  console.error('usage: node server/add-user.mjs [--print] <email>');
  process.exit(1);
}
const file = process.env.RG_MAPS_USERS_FILE ?? new URL('./users.json', import.meta.url).pathname;
let password = process.env.RG_MAPS_NEW_PASSWORD;
if (!password) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stderr, terminal: false });
  process.stderr.write(`Password for ${email} (min 12 chars): `);
  password = await new Promise((resolve) => rl.once('line', (line) => { rl.close(); resolve(line); }));
}
if (!password || password.length < 12) {
  console.error('\nPassword must be at least 12 characters.');
  process.exit(1);
}
if (printOnly) {
  process.stdout.write(`${email}:${hashPassword(password)}\n`);
  console.error('\nAdd the line above to RG_MAPS_USERS in the host settings (comma between entries).');
  process.exit(0);
}
const users = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).filter((u) => u.email !== email) : [];
users.push({ email, hash: hashPassword(password) });
fs.writeFileSync(file, JSON.stringify(users, null, 2) + '\n', { mode: 0o600 });
console.error(`\nSaved ${email} to ${file} (${users.length} user${users.length === 1 ? '' : 's'}).`);
