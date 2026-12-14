const readline = require('node:readline/promises');
const { stdin, stdout } = require('node:process');
const bcrypt = require('bcryptjs');
require('dotenv').config();
const { db } = require('../src/database');

async function main() {
  const username = process.argv[2]?.trim();
  if (!username || !/^[A-Za-z0-9._-]{3,40}$/.test(username)) {
    console.error('Cách dùng: npm run admin:create -- <tên-đăng-nhập>');
    process.exitCode = 1;
    return;
  }

  let password = process.env.WAREHOUSE_ADMIN_PASSWORD;
  let confirmation = password;
  if (!password) {
    if (stdin.isTTY) {
      const rl = readline.createInterface({ input: stdin, output: stdout });
      password = await rl.question('Mật khẩu quản trị (tối thiểu 12 ký tự): ');
      confirmation = await rl.question('Nhập lại mật khẩu: ');
      rl.close();
    } else {
      const input = await new Promise((resolve, reject) => {
        let value = '';
        stdin.setEncoding('utf8');
        stdin.on('data', chunk => { value += chunk; });
        stdin.on('end', () => resolve(value));
        stdin.on('error', reject);
      });
      [password, confirmation] = input.split(/\r?\n/);
    }
  }
  if (password.length < 12 || password !== confirmation) {
    console.error('Mật khẩu không khớp hoặc ngắn hơn 12 ký tự.');
    process.exitCode = 1;
    return;
  }

  try {
    const hash = await bcrypt.hash(password, 12);
    db.prepare("INSERT INTO users (username, password_hash, role) VALUES (?, ?, 'admin')").run(username, hash);
    console.log(`Đã tạo tài khoản quản trị "${username}".`);
  } catch (error) {
    if (error.code === 'SQLITE_CONSTRAINT_UNIQUE') {
      console.error('Tên đăng nhập đã tồn tại.');
    } else {
      throw error;
    }
    process.exitCode = 1;
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
