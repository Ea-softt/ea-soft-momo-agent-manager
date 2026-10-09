import { hashAdminPassword } from './admin.mjs';
// Read from stdin so the password is never included in process arguments.
let password = '';
for await (const chunk of process.stdin) password += chunk;
console.log(await hashAdminPassword(password.replace(/\r?\n$/, '')));
