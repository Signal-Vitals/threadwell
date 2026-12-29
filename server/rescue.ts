// For someone locked out with no administrator to help: gives them a new password and turns off two-step sign-in.
//   docker compose exec app node server/rescue.ts you@example.com
import { randomBytes } from 'node:crypto';
import { logSignIn } from './auth.ts';
import { asSystem, pool } from './db.ts';
import { hashPassword } from './passwords.ts';

const email = (process.argv[2] ?? '').trim().toLowerCase();
const password = randomBytes(15).toString('base64url');
const hash = await hashPassword(password);
const found = email && await asSystem(async (db) => {
  const user = (await db.query('SELECT id, account_id FROM app_user WHERE email = $1', [email])).rows[0];
  if (!user) return false;
  await db.query(`UPDATE app_user SET password_hash = $2, totp_secret = NULL, totp_step = NULL, recovery_hashes = '{}' WHERE id = $1`, [user.id, hash]);
  await db.query('DELETE FROM session WHERE user_id = $1', [user.id]);
  await logSignIn(db, user, 'password_reset', { ip: 'server', agent: 'rescue command' });
  return true;
});
console.log(found ? `New password for ${email}: ${password}\nSign in, change it, and turn two-step sign-in back on.`
  : 'Nobody signs in with that email. Usage: node server/rescue.ts you@example.com');
await pool.end();
process.exitCode = found ? 0 : 1;
