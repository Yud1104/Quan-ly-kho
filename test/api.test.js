const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const net = require('node:net');

async function unusedPort() {
  const server = net.createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  await new Promise(resolve => server.close(resolve));
  return port;
}

test('warehouse API validates permissions and preserves inventory ledger', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'warehouse-test-'));
  const port = await unusedPort();
  const env = {
    ...process.env,
    DATABASE_FILE: path.join(dir, 'warehouse.sqlite'),
    PORT: String(port),
    SESSION_SECRET: 'test-secret-with-more-than-thirty-two-characters',
    WAREHOUSE_ADMIN_PASSWORD: 'very-secure-password',
    NODE_ENV: 'test'
  };
  const adminSetup = spawnSync(process.execPath, ['scripts/create-admin.js', 'testadmin'], {
    cwd: path.join(__dirname, '..'),
    env,
    encoding: 'utf8'
  });
  assert.equal(adminSetup.status, 0, `${adminSetup.stdout}\n${adminSetup.stderr}`);

  const server = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env,
    stdio: 'ignore'
  });
  t.after(() => {
    server.kill('SIGTERM');
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const base = `http://127.0.0.1:${port}`;
  let ready = false;
  for (let attempt = 0; attempt < 50; attempt++) {
    try {
      await fetch(`${base}/api/session`);
      ready = true;
      break;
    } catch {
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
  assert.equal(ready, true, 'server did not start');

  const cookieJar = new Map();
  async function request(url, options = {}) {
    const response = await fetch(`${base}${url}`, {
      ...options,
      headers: {
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(cookieJar.size ? { Cookie: [...cookieJar.values()].join('; ') } : {}),
        ...(options.headers || {})
      }
    });
    const setCookie = response.headers.getSetCookie?.() || [];
    for (const header of setCookie) {
      const pair = header.split(';')[0];
      const separator = pair.indexOf('=');
      const name = pair.slice(0, separator);
      const value = pair.slice(separator + 1);
      if (value) cookieJar.set(name, pair);
      else cookieJar.delete(name);
    }
    const body = response.status === 204 ? null : await response.json();
    return { response, body };
  }
  const json = (method, body) => ({ method, body: JSON.stringify(body) });

  let result = await request('/api/session');
  assert.equal(result.body.user, null);
  result = await request('/api/login', json('POST', { username: 'testadmin', password: 'very-secure-password' }));
  assert.equal(result.response.status, 200);
  assert.equal(result.body.user.role, 'admin');

  result = await request('/api/items', json('POST', {
    id: 'EQ-1', name: 'Máy chiếu', category: 'Thiết bị', unit: 'Cái',
    location: 'Kệ A', totalQty: 5, minStock: 1, note: ''
  }));
  assert.equal(result.response.status, 201);

  result = await request('/api/loans', json('POST', {
    itemId: 'EQ-1', quantity: 2, borrower: 'Nguyễn An', department: 'Kỹ thuật',
    borrowDate: '2026-12-14', dueDate: '2026-12-10', note: ''
  }));
  assert.equal(result.response.status, 400, 'due date before loan date must be rejected');

  result = await request('/api/loans', json('POST', {
    itemId: 'EQ-1', quantity: 2, borrower: 'Nguyễn An', department: 'Kỹ thuật',
    borrowDate: '2026-12-14', dueDate: '2026-12-20', note: ''
  }));
  assert.equal(result.response.status, 201);
  result = await request('/api/stock/out', json('POST', {
    itemId: 'EQ-1', quantity: 4, date: '2026-12-14', person: 'Nhân viên', note: ''
  }));
  assert.equal(result.response.status, 409, 'must not stock out borrowed units');

  result = await request('/api/loans');
  const loanId = result.body[0].id;
  result = await request(`/api/loans/${loanId}/returns`, json('POST', {
    quantity: 1, date: '2026-12-15', person: 'Nguyễn An', note: ''
  }));
  assert.equal(result.response.status, 201);
  result = await request('/api/items');
  assert.equal(result.body[0].availableQty, 4);

  result = await request('/api/stocktake', json('POST', { itemId: 'EQ-1', countedQty: 3, note: 'Đối chiếu' }));
  assert.equal(result.response.status, 200);
  assert.equal(result.body.difference, -2);
  result = await request('/api/items');
  assert.equal(result.body[0].totalQty, 3);

  result = await request('/api/history');
  assert.ok(result.body.some(tx => tx.type === 'adjust' && tx.quantity === -2));
  assert.ok(result.body.every(tx => tx.actor === 'testadmin'));

  const backupResult = await request('/api/backup');
  assert.equal(backupResult.response.status, 200);
  const legacyBackup = {
    ...backupResult.body,
    items: backupResult.body.items.map(({ active, ...item }) => item),
    loans: backupResult.body.loans.map(({ quantity, department, ...loan }) => ({
      ...loan, qty: quantity, dept: department, returns: []
    })),
    transactions: backupResult.body.transactions.map(({ quantity, ...tx }) => ({ ...tx, qty: quantity }))
  };
  result = await request('/api/restore', json('POST', legacyBackup));
  assert.equal(result.response.status, 200, result.body.error);
  assert.equal(result.body.items, 1);
  result = await request('/api/restore', json('POST', { items: [], loans: [], transactions: [{ id: 'broken' }] }));
  assert.equal(result.response.status, 400);
  result = await request('/api/items');
  assert.equal(result.body.length, 1, 'invalid backups must not modify current data');

  result = await request('/api/users', json('POST', {
    username: 'warehouse-staff', password: 'staff-password-very-secure', role: 'staff'
  }));
  assert.equal(result.response.status, 201);
  result = await request('/api/logout', { method: 'POST' });
  assert.equal(result.response.status, 204);
  result = await request('/api/login', json('POST', {
    username: 'warehouse-staff', password: 'staff-password-very-secure'
  }));
  assert.equal(result.response.status, 200);
  assert.equal(result.body.user.role, 'staff');
  result = await request('/api/users');
  assert.equal(result.response.status, 403, 'staff cannot manage user accounts');
  result = await request('/api/stocktake', json('POST', { itemId: 'EQ-1', countedQty: 3, note: 'Denied' }));
  assert.equal(result.response.status, 403, 'staff cannot alter stock counts');
});
