const path = require('node:path');
const crypto = require('node:crypto');
require('dotenv').config();
const express = require('express');
const session = require('express-session');
const helmet = require('helmet');
const { rateLimit } = require('express-rate-limit');
const { z } = require('zod');
const { db } = require('./src/database');
const SQLiteSessionStore = require('./src/session-store');

const app = express();
const port = Number(process.env.PORT) || 3000;
const isProduction = process.env.NODE_ENV === 'production';
const sessionSecret = process.env.SESSION_SECRET;

if (isProduction && (!sessionSecret || sessionSecret.length < 32)) {
  throw new Error('SESSION_SECRET must be set to at least 32 characters in production.');
}

if (isProduction) app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(helmet());
app.use(express.json({ limit: '10mb' }));
app.use(session({
  store: new SQLiteSessionStore(db),
  name: 'warehouse.sid',
  secret: sessionSecret || crypto.randomBytes(48).toString('hex'),
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: 'strict',
    secure: isProduction,
    maxAge: 8 * 60 * 60 * 1000
  }
}));

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: 'Quá nhiều lần đăng nhập không thành công. Vui lòng thử lại sau 15 phút.' }
});

const idSchema = z.string().trim().min(1).max(40).regex(/^[A-Za-z0-9._-]+$/, 'Mã chỉ được gồm chữ, số, dấu chấm, gạch ngang và gạch dưới.');
const text = (max = 200) => z.string().trim().max(max);
const itemSchema = z.object({
  id: idSchema,
  name: text(160).min(1),
  category: text(100).default('Khác'),
  unit: text(40).default('Cái'),
  location: text(100).default('Kho chính'),
  totalQty: z.number().int().min(0).max(100000000),
  minStock: z.number().int().min(0).max(100000000).default(0),
  note: text(1000).default('')
}).strict();
const movementSchema = z.object({
  itemId: idSchema,
  quantity: z.number().int().min(1).max(1000000),
  date: z.iso.date(),
  person: text(160).min(1),
  note: text(1000).default(''),
  reason: text(100).optional()
}).strict();
const loanSchema = z.object({
  itemId: idSchema,
  quantity: z.number().int().min(1).max(1000000),
  borrower: text(160).min(1),
  department: text(120).default(''),
  borrowDate: z.iso.date(),
  dueDate: z.iso.date().optional().or(z.literal('')),
  note: text(1000).default('')
}).strict();

function apiError(res, status, message) {
  return res.status(status).json({ error: message });
}

function requireAuth(req, res, next) {
  if (!req.session.user) return apiError(res, 401, 'Vui lòng đăng nhập để tiếp tục.');
  const user = db.prepare('SELECT id, username, role, active FROM users WHERE id = ?').get(req.session.user.id);
  if (!user || !user.active) {
    req.session.destroy(() => {});
    return apiError(res, 401, 'Tài khoản đã bị khóa hoặc không còn tồn tại.');
  }
  req.session.user = publicUser(user);
  next();
}

function requireAdmin(req, res, next) {
  if (req.session.user?.role !== 'admin') return apiError(res, 403, 'Bạn không có quyền thực hiện thao tác này.');
  next();
}

function validBody(schema, req, res) {
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    apiError(res, 400, parsed.error.issues[0]?.message || 'Dữ liệu gửi lên không hợp lệ.');
    return null;
  }
  return parsed.data;
}

function recordTransaction({ type, item, quantity, date, person, note, actorId }) {
  db.prepare(`
    INSERT INTO transactions (id, type, item_id, item_name, quantity, date, time, person, note, actor_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    crypto.randomUUID(), type, item.id, item.name, quantity, date,
    new Date().toISOString(), person, note || '', actorId
  );
}

function availableQty(itemId) {
  const row = db.prepare(`
    SELECT i.total_qty - COALESCE(SUM(l.quantity - l.returned_qty), 0) AS available
    FROM items i
    LEFT JOIN loans l ON l.item_id = i.id AND l.status = 'borrowing'
    WHERE i.id = ? AND i.active = 1
  `).get(itemId);
  return row ? Math.max(0, row.available) : null;
}

function publicUser(user) {
  return { id: user.id, username: user.username, role: user.role, active: Boolean(user.active) };
}

function requireSameOrigin(req, res, next) {
  const origin = req.get('origin');
  if (origin && origin !== `${req.protocol}://${req.get('host')}`) {
    return apiError(res, 403, 'Nguồn yêu cầu không hợp lệ.');
  }
  next();
}

app.use('/api', requireSameOrigin);

app.get('/api/session', (req, res) => {
  res.json({ user: req.session.user || null });
});

app.post('/api/login', loginLimiter, (req, res, next) => {
  const parsed = z.object({
    username: text(80).min(1),
    password: z.string().min(1).max(200)
  }).safeParse(req.body);
  if (!parsed.success) return apiError(res, 400, 'Vui lòng nhập tên đăng nhập và mật khẩu.');
  const user = db.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE').get(parsed.data.username);
  if (!user || !user.active || !require('bcryptjs').compareSync(parsed.data.password, user.password_hash)) {
    return apiError(res, 401, 'Tên đăng nhập hoặc mật khẩu không đúng.');
  }
  req.session.regenerate((err) => {
    if (err) return next(err);
    req.session.user = publicUser(user);
    req.session.save((saveErr) => {
      if (saveErr) return next(saveErr);
      res.json({ user: req.session.user });
    });
  });
});

app.post('/api/logout', requireAuth, (req, res, next) => {
  req.session.destroy((err) => {
    if (err) return next(err);
    res.clearCookie('warehouse.sid', { httpOnly: true, sameSite: 'strict', secure: isProduction });
    res.status(204).end();
  });
});

app.get('/api/dashboard', requireAuth, (req, res) => {
  const items = db.prepare(`
    SELECT i.id, i.name, i.total_qty, i.min_stock,
      i.total_qty - COALESCE(SUM(CASE WHEN l.status = 'borrowing' THEN l.quantity - l.returned_qty ELSE 0 END), 0) AS available_qty
    FROM items i LEFT JOIN loans l ON l.item_id = i.id
    WHERE i.active = 1 GROUP BY i.id
  `).all();
  const loans = db.prepare("SELECT COUNT(*) AS count FROM loans WHERE status = 'borrowing'").get().count;
  const overdue = db.prepare("SELECT COUNT(*) AS count FROM loans WHERE status = 'borrowing' AND due_date <> '' AND due_date < date('now', 'localtime')").get().count;
  res.json({
    itemCount: items.length,
    totalOwned: items.reduce((sum, item) => sum + item.total_qty, 0),
    totalAvailable: items.reduce((sum, item) => sum + item.available_qty, 0),
    totalBorrowed: items.reduce((sum, item) => sum + item.total_qty - item.available_qty, 0),
    lowStock: items.filter(item => item.available_qty <= item.min_stock).length,
    activeLoans: loans,
    overdueLoans: overdue
  });
});

app.get('/api/items', requireAuth, (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 100);
  const rows = db.prepare(`
    SELECT i.id, i.name, i.category, i.unit, i.location, i.total_qty AS totalQty,
      i.min_stock AS minStock, i.note, i.active,
      COALESCE(SUM(CASE WHEN l.status = 'borrowing' THEN l.quantity - l.returned_qty ELSE 0 END), 0) AS borrowedQty
    FROM items i LEFT JOIN loans l ON l.item_id = i.id
    WHERE i.active = 1 AND (? = '' OR i.id LIKE ? OR i.name LIKE ? OR i.note LIKE ?)
    GROUP BY i.id ORDER BY i.name COLLATE NOCASE
  `).all(q, `%${q}%`, `%${q}%`, `%${q}%`);
  res.json(rows.map(item => ({ ...item, availableQty: Math.max(0, item.totalQty - item.borrowedQty) })));
});

app.post('/api/items', requireAuth, (req, res) => {
  const input = validBody(itemSchema, req, res);
  if (!input) return;
  try {
    const createItem = db.transaction(() => {
      db.prepare(`
        INSERT INTO items (id, name, category, unit, location, total_qty, min_stock, note, created_by)
        VALUES (@id, @name, @category, @unit, @location, @totalQty, @minStock, @note, @actorId)
      `).run({ ...input, actorId: req.session.user.id });
      if (input.totalQty > 0) {
        recordTransaction({
          type: 'in', item: input, quantity: input.totalQty, date: new Date().toISOString().slice(0, 10),
          person: req.session.user.username, note: 'Tồn kho ban đầu', actorId: req.session.user.id
        });
      }
    });
    createItem();
    res.status(201).json({ ok: true });
  } catch (error) {
    if (error.code === 'SQLITE_CONSTRAINT_PRIMARYKEY' || error.code === 'SQLITE_CONSTRAINT_UNIQUE') {
      return apiError(res, 409, 'Mã đồ vật đã tồn tại.');
    }
    throw error;
  }
});

app.patch('/api/items/:id', requireAuth, requireAdmin, (req, res) => {
  const input = validBody(itemSchema.omit({ id: true }), req, res);
  if (!input) return;
  const id = req.params.id;
  const item = db.prepare("SELECT * FROM items WHERE id = ? AND active = 1").get(id);
  if (!item) return apiError(res, 404, 'Không tìm thấy đồ vật.');
  const borrowed = db.prepare("SELECT COALESCE(SUM(quantity - returned_qty), 0) AS qty FROM loans WHERE item_id = ? AND status = 'borrowing'").get(id).qty;
  if (input.totalQty < borrowed) return apiError(res, 400, `Tổng tồn không thể thấp hơn số đang mượn (${borrowed}).`);
  const update = db.transaction(() => {
    db.prepare(`
      UPDATE items SET name=@name, category=@category, unit=@unit, location=@location,
        total_qty=@totalQty, min_stock=@minStock, note=@note WHERE id=@id
    `).run({ ...input, id });
    const diff = input.totalQty - item.total_qty;
    if (diff !== 0) recordTransaction({
      type: 'adjust', item: { id, name: input.name }, quantity: diff,
      date: new Date().toISOString().slice(0, 10), person: req.session.user.username,
      note: 'Điều chỉnh tổng tồn', actorId: req.session.user.id
    });
  });
  update();
  res.json({ ok: true });
});

app.delete('/api/items/:id', requireAuth, requireAdmin, (req, res) => {
  const item = db.prepare("SELECT * FROM items WHERE id = ? AND active = 1").get(req.params.id);
  if (!item) return apiError(res, 404, 'Không tìm thấy đồ vật.');
  const borrowed = db.prepare("SELECT COALESCE(SUM(quantity - returned_qty), 0) AS qty FROM loans WHERE item_id = ? AND status = 'borrowing'").get(item.id).qty;
  if (borrowed > 0) return apiError(res, 409, 'Không thể ngừng theo dõi món hàng đang được mượn.');
  db.prepare('UPDATE items SET active = 0 WHERE id = ?').run(item.id);
  recordTransaction({
    type: 'adjust', item, quantity: 0, date: new Date().toISOString().slice(0, 10),
    person: req.session.user.username, note: 'Ngừng theo dõi mã đồ vật', actorId: req.session.user.id
  });
  res.status(204).end();
});

app.post('/api/stock/:type', requireAuth, (req, res) => {
  if (!['in', 'out'].includes(req.params.type)) return apiError(res, 404, 'Loại giao dịch không hợp lệ.');
  const input = validBody(movementSchema, req, res);
  if (!input) return;
  const item = db.prepare('SELECT * FROM items WHERE id = ? AND active = 1').get(input.itemId);
  if (!item) return apiError(res, 404, 'Không tìm thấy đồ vật.');
  const commit = db.transaction(() => {
    if (req.params.type === 'out') {
      const available = availableQty(item.id);
      if (input.quantity > available) throw new Error(`Tồn khả dụng chỉ còn ${available} ${item.unit}.`);
      db.prepare('UPDATE items SET total_qty = total_qty - ? WHERE id = ?').run(input.quantity, item.id);
    } else {
      db.prepare('UPDATE items SET total_qty = total_qty + ? WHERE id = ?').run(input.quantity, item.id);
    }
    recordTransaction({
      type: req.params.type, item, quantity: input.quantity, date: input.date,
      person: input.person, note: [input.reason, input.note].filter(Boolean).join(' — '),
      actorId: req.session.user.id
    });
  });
  try {
    commit();
    res.status(201).json({ ok: true });
  } catch (error) {
    if (error.message.startsWith('Tồn khả dụng')) return apiError(res, 409, error.message);
    throw error;
  }
});

app.post('/api/loans', requireAuth, (req, res) => {
  const input = validBody(loanSchema, req, res);
  if (!input) return;
  if (input.dueDate && input.dueDate < input.borrowDate) return apiError(res, 400, 'Hạn trả không thể trước ngày mượn.');
  const item = db.prepare('SELECT * FROM items WHERE id = ? AND active = 1').get(input.itemId);
  if (!item) return apiError(res, 404, 'Không tìm thấy đồ vật.');
  const create = db.transaction(() => {
    const available = availableQty(item.id);
    if (input.quantity > available) throw new Error(`Tồn khả dụng chỉ còn ${available} ${item.unit}.`);
    const id = crypto.randomUUID();
    db.prepare(`
      INSERT INTO loans (id, item_id, item_name, borrower, department, quantity, borrowed_date, due_date, note, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, item.id, item.name, input.borrower, input.department, input.quantity, input.borrowDate, input.dueDate || '', input.note, req.session.user.id);
    recordTransaction({
      type: 'borrow', item, quantity: input.quantity, date: input.borrowDate,
      person: input.department ? `${input.borrower} (${input.department})` : input.borrower,
      note: input.dueDate ? `Hạn trả: ${input.dueDate}${input.note ? ` — ${input.note}` : ''}` : input.note,
      actorId: req.session.user.id
    });
  });
  try {
    create();
    res.status(201).json({ ok: true });
  } catch (error) {
    if (error.message.startsWith('Tồn khả dụng')) return apiError(res, 409, error.message);
    throw error;
  }
});

app.get('/api/loans', requireAuth, (req, res) => {
  const loans = db.prepare(`
    SELECT l.*, u.username AS created_by_name
    FROM loans l LEFT JOIN users u ON u.id = l.created_by
    ORDER BY CASE WHEN l.status = 'borrowing' THEN 0 ELSE 1 END, l.borrowed_date DESC
  `).all();
  res.json(loans);
});

app.post('/api/loans/:id/returns', requireAuth, (req, res) => {
  const input = validBody(z.object({
    quantity: z.number().int().min(1).max(1000000),
    date: z.iso.date(),
    person: text(160).min(1),
    note: text(1000).default('')
  }).strict(), req, res);
  if (!input) return;
  const loan = db.prepare("SELECT * FROM loans WHERE id = ? AND status = 'borrowing'").get(req.params.id);
  if (!loan) return apiError(res, 404, 'Không tìm thấy phiếu mượn đang mở.');
  const remaining = loan.quantity - loan.returned_qty;
  if (input.quantity > remaining) return apiError(res, 400, `Số lượng trả không thể vượt quá ${remaining}.`);
  const item = { id: loan.item_id, name: loan.item_name };
  const commit = db.transaction(() => {
    const returnedQty = loan.returned_qty + input.quantity;
    db.prepare('UPDATE loans SET returned_qty = ?, status = ? WHERE id = ?')
      .run(returnedQty, returnedQty === loan.quantity ? 'returned' : 'borrowing', loan.id);
    recordTransaction({
      type: 'return', item, quantity: input.quantity, date: input.date,
      person: input.person, note: `Trả phiếu ${loan.borrower}${input.note ? ` — ${input.note}` : ''}`,
      actorId: req.session.user.id
    });
  });
  commit();
  res.status(201).json({ ok: true });
});

app.post('/api/loans/:id/cancel', requireAuth, requireAdmin, (req, res) => {
  const loan = db.prepare("SELECT * FROM loans WHERE id = ? AND status = 'borrowing'").get(req.params.id);
  if (!loan) return apiError(res, 404, 'Không tìm thấy phiếu mượn đang mở.');
  const remaining = loan.quantity - loan.returned_qty;
  const cancel = db.transaction(() => {
    db.prepare("UPDATE loans SET status = 'cancelled' WHERE id = ?").run(loan.id);
    recordTransaction({
      type: 'adjust', item: { id: loan.item_id, name: loan.item_name }, quantity: remaining,
      date: new Date().toISOString().slice(0, 10), person: req.session.user.username,
      note: `Hủy phiếu mượn ${loan.borrower}; hoàn trả ${remaining} khả dụng`,
      actorId: req.session.user.id
    });
  });
  cancel();
  res.status(204).end();
});

app.post('/api/stocktake', requireAuth, requireAdmin, (req, res) => {
  const input = validBody(z.object({
    itemId: idSchema,
    countedQty: z.number().int().min(0).max(100000000),
    note: text(500).min(1)
  }).strict(), req, res);
  if (!input) return;
  const item = db.prepare('SELECT * FROM items WHERE id = ? AND active = 1').get(input.itemId);
  if (!item) return apiError(res, 404, 'Không tìm thấy đồ vật.');
  const borrowed = db.prepare("SELECT COALESCE(SUM(quantity - returned_qty), 0) AS qty FROM loans WHERE item_id = ? AND status = 'borrowing'").get(item.id).qty;
  if (input.countedQty < borrowed) return apiError(res, 400, `Số kiểm kê không thể thấp hơn số đang mượn (${borrowed}).`);
  const difference = input.countedQty - item.total_qty;
  if (!difference) return res.json({ ok: true, difference: 0 });
  const commit = db.transaction(() => {
    db.prepare('UPDATE items SET total_qty = ? WHERE id = ?').run(input.countedQty, item.id);
    recordTransaction({
      type: 'adjust', item, quantity: difference, date: new Date().toISOString().slice(0, 10),
      person: req.session.user.username, note: `Kiểm kê: ${input.note}`,
      actorId: req.session.user.id
    });
  });
  commit();
  res.json({ ok: true, difference });
});

app.get('/api/history', requireAuth, (req, res) => {
  const type = String(req.query.type || '').slice(0, 20);
  const from = String(req.query.from || '').slice(0, 10);
  const to = String(req.query.to || '').slice(0, 10);
  const q = String(req.query.q || '').trim().slice(0, 100);
  const rows = db.prepare(`
    SELECT t.*, u.username AS actor
    FROM transactions t LEFT JOIN users u ON u.id = t.actor_id
    WHERE (? = '' OR t.type = ?) AND (? = '' OR t.date >= ?) AND (? = '' OR t.date <= ?)
      AND (? = '' OR t.item_id LIKE ? OR t.item_name LIKE ? OR t.person LIKE ? OR t.note LIKE ?)
    ORDER BY t.created_at DESC, t.rowid DESC LIMIT 2000
  `).all(type, type, from, from, to, to, q, `%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`);
  res.json(rows);
});

app.get('/api/users', requireAuth, requireAdmin, (_req, res) => {
  res.json(db.prepare('SELECT id, username, role, active FROM users ORDER BY username COLLATE NOCASE').all().map(publicUser));
});

app.post('/api/users', requireAuth, requireAdmin, async (req, res, next) => {
  const parsed = z.object({
    username: z.string().trim().min(3).max(40).regex(/^[A-Za-z0-9._-]+$/),
    password: z.string().min(12).max(200),
    role: z.enum(['admin', 'staff'])
  }).strict().safeParse(req.body);
  if (!parsed.success) return apiError(res, 400, parsed.error.issues[0]?.message || 'Thông tin tài khoản không hợp lệ.');
  try {
    const passwordHash = await require('bcryptjs').hash(parsed.data.password, 12);
    const result = db.prepare('INSERT INTO users (username, password_hash, role) VALUES (?, ?, ?)')
      .run(parsed.data.username, passwordHash, parsed.data.role);
    res.status(201).json({ id: result.lastInsertRowid, username: parsed.data.username, role: parsed.data.role, active: true });
  } catch (error) {
    if (error.code === 'SQLITE_CONSTRAINT_UNIQUE') return apiError(res, 409, 'Tên đăng nhập đã tồn tại.');
    next(error);
  }
});

app.patch('/api/users/:id/active', requireAuth, requireAdmin, (req, res) => {
  const parsed = z.object({ active: z.boolean() }).safeParse(req.body);
  if (!parsed.success) return apiError(res, 400, 'Trạng thái tài khoản không hợp lệ.');
  const targetId = Number(req.params.id);
  if (!Number.isInteger(targetId)) return apiError(res, 400, 'Mã người dùng không hợp lệ.');
  if (targetId === req.session.user.id && !parsed.data.active) return apiError(res, 400, 'Không thể tự khóa tài khoản đang đăng nhập.');
  const target = db.prepare('SELECT id, role, active FROM users WHERE id = ?').get(targetId);
  if (!target) return apiError(res, 404, 'Không tìm thấy tài khoản.');
  if (target.role === 'admin' && target.active && !parsed.data.active) {
    const activeAdmins = db.prepare("SELECT COUNT(*) AS count FROM users WHERE role = 'admin' AND active = 1").get().count;
    if (activeAdmins <= 1) return apiError(res, 409, 'Không thể khóa tài khoản quản trị viên cuối cùng.');
  }
  db.prepare('UPDATE users SET active = ? WHERE id = ?').run(Number(parsed.data.active), targetId);
  res.json({ ok: true });
});

app.get('/api/backup', requireAuth, requireAdmin, (_req, res) => {
  const backup = {
    version: 1,
    exportedAt: new Date().toISOString(),
    items: db.prepare('SELECT id, name, category, unit, location, total_qty AS totalQty, min_stock AS minStock, note, active FROM items ORDER BY id').all(),
    loans: db.prepare('SELECT id, item_id AS itemId, item_name AS itemName, borrower, department, quantity, returned_qty AS returnedQty, borrowed_date AS borrowDate, due_date AS dueDate, note, status FROM loans ORDER BY borrowed_date').all(),
    transactions: db.prepare('SELECT id, type, item_id AS itemId, item_name AS itemName, quantity, date, time, person, note FROM transactions ORDER BY created_at').all()
  };
  res.setHeader('Content-Disposition', `attachment; filename="warehouse-backup-${new Date().toISOString().slice(0, 10)}.json"`);
  res.json(backup);
});

app.post('/api/restore', requireAuth, requireAdmin, (req, res) => {
  const raw = req.body;
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.items) ||
      !Array.isArray(raw.loans) || !Array.isArray(raw.transactions)) {
    return apiError(res, 400, 'Tệp sao lưu cần có danh sách mặt hàng, phiếu mượn và giao dịch.');
  }

  const normalizedRaw = {
    items: raw.items.map(item => item && typeof item === 'object' ? {
      id: item.id, name: item.name, category: item.category, unit: item.unit,
      location: item.location, totalQty: item.totalQty, minStock: item.minStock,
      note: item.note, active: item.active ?? true
    } : item),
    loans: raw.loans.map(loan => loan && typeof loan === 'object' ? {
      id: loan.id, itemId: loan.itemId, itemName: loan.itemName, borrower: loan.borrower,
      department: loan.department ?? loan.dept ?? '', quantity: loan.quantity ?? loan.qty,
      returnedQty: loan.returnedQty ?? 0, borrowDate: loan.borrowDate,
      dueDate: loan.dueDate ?? '', note: loan.note ?? '',
      status: loan.status
    } : loan),
    transactions: raw.transactions.map(tx => tx && typeof tx === 'object' ? {
      id: tx.id, type: tx.type, itemId: tx.itemId, itemName: tx.itemName,
      quantity: tx.quantity ?? tx.qty, date: tx.date, time: tx.time ?? '',
      person: tx.person ?? '', note: tx.note ?? ''
    } : tx)
  };
  const parsed = z.object({
    items: z.array(z.object({
      id: idSchema,
      name: text(160).min(1),
      category: text(100).default('Khác'),
      unit: text(40).default('Cái'),
      location: text(100).default('Kho chính'),
      totalQty: z.number().int().min(0).max(100000000),
      minStock: z.number().int().min(0).max(100000000).default(0),
      note: text(1000).default(''),
      active: z.boolean().default(true)
    }).strict()).max(50000),
    loans: z.array(z.object({
      id: text(100).min(1),
      itemId: idSchema,
      itemName: text(160).min(1),
      borrower: text(160).min(1),
      department: text(120).default(''),
      quantity: z.number().int().min(1).max(1000000),
      returnedQty: z.number().int().min(0).max(1000000).default(0),
      borrowDate: z.iso.date(),
      dueDate: z.iso.date().or(z.literal('')).default(''),
      note: text(1000).default(''),
      status: z.enum(['borrowing', 'returned', 'cancelled'])
    }).strict()).max(50000),
    transactions: z.array(z.object({
      id: text(100).min(1),
      type: z.enum(['in', 'out', 'borrow', 'return', 'adjust']),
      itemId: idSchema,
      itemName: text(160).min(1),
      quantity: z.number().int().min(-100000000).max(100000000),
      date: z.iso.date(),
      time: text(40).default(''),
      person: text(160).default(''),
      note: text(1000).default('')
    }).strict()).max(100000)
  }).safeParse(normalizedRaw);
  if (!parsed.success) return apiError(res, 400, parsed.error.issues[0]?.message || 'Dữ liệu sao lưu không hợp lệ.');

  const backup = parsed.data;
  const itemIds = new Set();
  for (const item of backup.items) {
    const normalizedId = item.id.toLocaleLowerCase();
    if (itemIds.has(normalizedId)) return apiError(res, 400, 'Mã mặt hàng bị trùng trong tệp sao lưu.');
    itemIds.add(normalizedId);
  }

  const loanIds = new Set();
  const borrowedByItem = new Map();
  for (const loan of backup.loans) {
    const normalizedLoanId = loan.id.toLocaleLowerCase();
    if (loanIds.has(normalizedLoanId)) return apiError(res, 400, 'Mã phiếu mượn bị trùng trong tệp sao lưu.');
    loanIds.add(normalizedLoanId);
    if (!itemIds.has(loan.itemId.toLocaleLowerCase()) || loan.returnedQty > loan.quantity) {
      return apiError(res, 400, 'Phiếu mượn tham chiếu mặt hàng không hợp lệ hoặc có số lượng trả sai.');
    }
    if (loan.status === 'borrowing') {
      const current = borrowedByItem.get(loan.itemId.toLocaleLowerCase()) || 0;
      borrowedByItem.set(loan.itemId.toLocaleLowerCase(), current + loan.quantity - loan.returnedQty);
    }
  }
  for (const item of backup.items) {
    if ((borrowedByItem.get(item.id.toLocaleLowerCase()) || 0) > item.totalQty) {
      return apiError(res, 400, `Tổng tồn của ${item.id} thấp hơn số lượng đang cho mượn.`);
    }
  }
  const transactionIds = new Set();
  for (const tx of backup.transactions) {
    const normalizedTxId = tx.id.toLocaleLowerCase();
    if (transactionIds.has(normalizedTxId)) return apiError(res, 400, 'Mã giao dịch bị trùng trong tệp sao lưu.');
    transactionIds.add(normalizedTxId);
  }

  const restore = db.transaction(() => {
    db.prepare('DELETE FROM loans').run();
    db.prepare('DELETE FROM transactions').run();
    db.prepare('DELETE FROM items').run();
    const insertItem = db.prepare(`
      INSERT INTO items (id, name, category, unit, location, total_qty, min_stock, note, active, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const item of backup.items) {
      insertItem.run(item.id, item.name, item.category, item.unit, item.location,
        item.totalQty, item.minStock, item.note, Number(item.active), req.session.user.id);
    }
    const insertLoan = db.prepare(`
      INSERT INTO loans (id, item_id, item_name, borrower, department, quantity, returned_qty,
        borrowed_date, due_date, note, status, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const loan of backup.loans) {
      insertLoan.run(loan.id, loan.itemId, loan.itemName, loan.borrower, loan.department,
        loan.quantity, loan.returnedQty, loan.borrowDate, loan.dueDate, loan.note, loan.status, req.session.user.id);
    }
    const insertTransaction = db.prepare(`
      INSERT INTO transactions (id, type, item_id, item_name, quantity, date, time, person, note, actor_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const tx of backup.transactions) {
      insertTransaction.run(tx.id, tx.type, tx.itemId, tx.itemName, tx.quantity, tx.date,
        tx.time, tx.person, tx.note, req.session.user.id);
    }
  });
  try {
    restore();
    res.json({
      ok: true,
      items: backup.items.length,
      loans: backup.loans.length,
      transactions: backup.transactions.length
    });
  } catch (error) {
    console.error(error);
    apiError(res, 400, 'Không thể khôi phục dữ liệu; dữ liệu hiện tại vẫn được giữ nguyên.');
  }
});

app.use('/api', (_req, res) => apiError(res, 404, 'Không tìm thấy API.'));
app.use(express.static(path.join(__dirname, 'public')));
app.get('/{*path}', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

app.use((err, _req, res, _next) => {
  console.error(err);
  if (res.headersSent) return;
  res.status(500).json({ error: 'Có lỗi hệ thống. Vui lòng thử lại hoặc liên hệ quản trị viên.' });
});

app.listen(port, () => {
  console.log(`Quản lý kho đang chạy tại http://localhost:${port}`);
});
