// Adds or updates an RG Maps user:  node server/add-user.mjs someone@rgbuyshomes.com
// The password is read from stdin (or RG_MAPS_NEW_PASSWORD) and stored only as an scrypt hash
// in server/users.json (git-ignored) or RG_MAPS_USERS_FILE.
// With --print, nothing is written: it prints one `email:scrypt$…` entry for the RG_MAPS_USERS
// setting on the host (comma-separate several entries).
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import readline from 'node:readline';
import { hashPassword } from './auth.mjs';

const args = process.argv.slice(2);
const printOnly = args.includes('--print');
const email = (args.find((a) => !a.startsWith('--')) ?? '').trim().toLowerCase();
if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
  console.error('usage: node server/add-user.mjs [--print] <email>');
  process.exit(1);
}
const file = process.env.RG_MAPS_USERS_FILE ?? fileURLToPath(new URL('./users.json', import.meta.url));
/** In a terminal, read the password without echoing it; otherwise read one line from piped stdin. */
function promptHidden(prompt) {
  process.stderr.write(prompt);
  const stdin = process.stdin;
  if (!stdin.isTTY || typeof stdin.setRawMode !== 'function') {
    const rl = readline.createInterface({ input: stdin, terminal: false });
    return new Promise((resolve) => rl.once('line', (line) => { rl.close(); resolve(line); }));
  }
  return new Promise((resolve) => {
    let value = '';
    const done = (result) => { stdin.setRawMode(false); stdin.pause(); stdin.off('data', onData); process.stderr.write('\n'); resolve(result); };
    const onData = (chunk) => {
      for (const ch of chunk.toString('utf8')) {
        if (ch === '\r' || ch === '\n') return done(value);
        if (ch === '\u0003') { done(''); process.exit(130); } // Ctrl+C
        if (ch === '\u0004') return done(value); // Ctrl+D
        if (ch === '\u007f' || ch === '\b') value = value.slice(0, -1);
        else if (ch >= ' ') value += ch;
      }
    };
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on('data', onData);
  });
}

let password = process.env.RG_MAPS_NEW_PASSWORD;
if (!password) password = await promptHidden(`Password for ${email} (min 12 chars, not shown): `);
if (!password || password.length < 12) {
  console.error('\nPassword must be at least 12 characters.');
  process.exit(1);
}
if (printOnly) {
  process.stdout.write(`${email}:${hashPassword(password)}\n`);
  console.error(`\nCopy the single line above that starts with "${email}:scrypt$" into RG_MAPS_USERS (comma between entries).`);
  process.exit(0);
}
const users = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).filter((u) => u.email !== email) : [];
users.push({ email, hash: hashPassword(password) });
fs.writeFileSync(file, JSON.stringify(users, null, 2) + '\n', { mode: 0o600 });
console.error(`\nSaved ${email} to ${file} (${users.length} user${users.length === 1 ? '' : 's'}).`);
