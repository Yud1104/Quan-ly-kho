const state = {
  user: null,
  items: [],
  loans: [],
  history: [],
  users: [],
  dashboard: null,
  editingItemId: null
};

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const today = () => new Date().toLocaleDateString('en-CA');
let toastTimer;

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[char]);
}

function showToast(message, error = false) {
  const toast = $('#toast');
  toast.textContent = message;
  toast.classList.toggle('error', error);
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), 3200);
}

async function api(url, options = {}) {
  const response = await fetch(url, {
    credentials: 'same-origin',
    ...options,
    headers: {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {})
    }
  });
  if (response.status === 204) return null;
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 401 && !url.endsWith('/login')) showLogin();
    throw new Error(data.error || 'Không thể hoàn tất yêu cầu.');
  }
  return data;
}

function showLogin() {
  $('#loginScreen').hidden = false;
  $('#app').hidden = true;
  $('#loginPassword').value = '';
}

function showApp(user) {
  state.user = user;
  document.body.classList.toggle('is-admin', user.role === 'admin');
  $('#userBadge').textContent = `${user.username} · ${user.role === 'admin' ? 'Quản trị viên' : 'Nhân viên'}`;
  $('#loginScreen').hidden = true;
  $('#app').hidden = false;
}

function setActiveTab(tab) {
  if (['stocktake', 'users'].includes(tab) && state.user.role !== 'admin') return;
  $$('.tab').forEach(button => button.classList.toggle('active', button.dataset.tab === tab));
  $$('.panel').forEach(panel => panel.classList.toggle('active', panel.id === `panel-${tab}`));
  if (tab === 'users') loadUsers();
  if (tab === 'loans') renderLoans();
  if (tab === 'history') loadHistory();
}

function setSelectOptions(select, items) {
  const previous = select.value;
  select.innerHTML = '<option value="">Chọn mặt hàng…</option>' + items.map(item =>
    `<option value="${esc(item.id)}">[${esc(item.id)}] ${esc(item.name)} · còn ${item.availableQty} ${esc(item.unit)}</option>`
  ).join('');
  if (items.some(item => item.id === previous)) select.value = previous;
}

function updateSelects() {
  $$('.item-select').forEach(select => setSelectOptions(select, state.items));
  const categories = [...new Set(state.items.map(item => item.category).filter(Boolean))].sort();
  const locations = [...new Set(state.items.map(item => item.location).filter(Boolean))].sort();
  const categoryFilter = $('#categoryFilter');
  const locationFilter = $('#locationFilter');
  const categoryValue = categoryFilter.value;
  const locationValue = locationFilter.value;
  categoryFilter.innerHTML = '<option value="">Tất cả nhóm</option>' + categories.map(value => `<option>${esc(value)}</option>`).join('');
  locationFilter.innerHTML = '<option value="">Tất cả vị trí</option>' + locations.map(value => `<option>${esc(value)}</option>`).join('');
  categoryFilter.value = categoryValue;
  locationFilter.value = locationValue;
}

function renderDashboard() {
  const d = state.dashboard;
  if (!d) return;
  $('#metricItems').textContent = d.itemCount;
  $('#metricAvailable').textContent = d.totalAvailable;
  $('#metricOwned').textContent = `Trên tổng ${d.totalOwned} đơn vị sở hữu`;
  $('#metricBorrowed').textContent = d.totalBorrowed;
  $('#metricLoans').textContent = `${d.activeLoans} phiếu chưa trả`;
  $('#metricAlerts').textContent = d.lowStock + d.overdueLoans;
  $('#metricOverdue').textContent = `${d.overdueLoans} phiếu quá hạn`;
  $('#loanTabBadge').textContent = d.activeLoans;
  const low = state.items.filter(item => item.availableQty <= item.minStock);
  $('#lowStockRows').innerHTML = low.length ? low.map(item => `
    <tr><td><span class="code">${esc(item.id)}</span><span class="subline">${esc(item.name)}</span></td>
    <td>${esc(item.location)}</td><td class="numeric"><span class="pill ${item.availableQty === 0 ? 'bad' : 'warn'}">${item.availableQty} ${esc(item.unit)}</span></td>
    <td class="numeric">${item.minStock}</td></tr>`).join('') : '<tr><td colspan="4" class="empty">Không có mặt hàng nào cần bổ sung.</td></tr>';
  const overdue = state.loans.filter(loan => loan.status === 'borrowing' && loan.due_date && loan.due_date < today());
  $('#overdueList').innerHTML = overdue.length ? overdue.slice(0, 6).map(loan => `
    <div class="compact-row"><div><strong>${esc(loan.borrower)} · ${esc(loan.item_name)}</strong><small>Hạn trả ${esc(loan.due_date)}</small></div><span class="pill bad">Quá hạn</span></div>`).join('') : '<div class="empty">Không có phiếu mượn quá hạn.</div>';
}

function renderItems() {
  const q = $('#itemSearch').value.trim().toLocaleLowerCase();
  const category = $('#categoryFilter').value;
  const location = $('#locationFilter').value;
  const filter = $('#stockFilter').value;
  const items = state.items.filter(item => {
    const matchesText = `${item.id} ${item.name} ${item.note}`.toLocaleLowerCase().includes(q);
    const isLow = item.availableQty <= item.minStock;
    return matchesText && (!category || item.category === category) && (!location || item.location === location)
      && (!filter || (filter === 'low' ? isLow : item.availableQty > 0));
  });
  $('#itemRows').innerHTML = items.length ? items.map(item => {
    const low = item.availableQty <= item.minStock;
    const status = item.availableQty === 0 ? '<span class="pill bad">Hết khả dụng</span>'
      : low ? '<span class="pill warn">Tồn thấp</span>' : '<span class="pill good">Đủ hàng</span>';
    return `<tr>
      <td><span class="code">${esc(item.id)}</span></td>
      <td><span class="item-name">${esc(item.name)}</span>${item.note ? `<span class="subline">${esc(item.note)}</span>` : ''}</td>
      <td>${esc(item.category)}</td><td>${esc(item.location)}</td>
      <td class="numeric">${item.totalQty} ${esc(item.unit)}</td>
      <td class="numeric">${item.borrowedQty}</td><td class="numeric"><strong>${item.availableQty}</strong></td>
      <td class="numeric">${item.minStock}</td><td>${status}</td>
      <td><div class="row-actions">
        <button class="button mini" data-quick="in" data-id="${esc(item.id)}">＋ Nhập</button>
        <button class="button mini" data-quick="out" data-id="${esc(item.id)}">− Xuất</button>
        <button class="button mini" data-quick="loan" data-id="${esc(item.id)}">Mượn</button>
        ${state.user.role === 'admin' ? `<button class="button mini" data-edit="${esc(item.id)}">Sửa</button><button class="button mini" data-deactivate="${esc(item.id)}">Ngừng</button>` : ''}
      </div></td>
    </tr>`;
  }).join('') : '<tr><td colspan="10" class="empty">Không tìm thấy mặt hàng phù hợp.</td></tr>';
}

function renderLoans() {
  const filter = $('#loanFilter').value;
  const isOverdue = loan => loan.status === 'borrowing' && loan.due_date && loan.due_date < today();
  const loans = state.loans.filter(loan => {
    if (filter === 'open') return loan.status === 'borrowing';
    if (filter === 'overdue') return isOverdue(loan);
    if (filter === 'returned') return loan.status === 'returned';
    return true;
  });
  $('#loanRows').innerHTML = loans.length ? loans.map(loan => {
    const overdue = isOverdue(loan);
    const remaining = loan.quantity - loan.returned_qty;
    const status = loan.status === 'returned' ? '<span class="pill good">Đã trả</span>'
      : loan.status === 'cancelled' ? '<span class="pill">Đã hủy</span>'
        : overdue ? '<span class="pill bad">Quá hạn</span>' : '<span class="pill warn">Đang mượn</span>';
    return `<tr>
      <td><span class="code">${esc(loan.item_id)}</span><span class="subline">${esc(loan.item_name)}</span></td>
      <td><span class="item-name">${esc(loan.borrower)}</span>${loan.department ? `<span class="subline">${esc(loan.department)}</span>` : ''}</td>
      <td class="numeric">${loan.quantity} / ${loan.returned_qty}</td>
      <td>${esc(loan.borrowed_date)}<span class="subline">Hạn: ${esc(loan.due_date || 'Không hẹn')}</span></td>
      <td>${status}</td><td><div class="row-actions">
        ${loan.status === 'borrowing' ? `<button class="button mini" data-return="${esc(loan.id)}" data-remaining="${remaining}" data-borrower="${esc(loan.borrower)}">Trả đồ</button>` : ''}
        ${state.user.role === 'admin' && loan.status === 'borrowing' ? `<button class="button mini" data-cancel-loan="${esc(loan.id)}">Hủy</button>` : ''}
      </div></td></tr>`;
  }).join('') : '<tr><td colspan="6" class="empty">Không có phiếu mượn phù hợp.</td></tr>';
}

async function loadHistory() {
  const params = new URLSearchParams();
  if ($('#historySearch').value.trim()) params.set('q', $('#historySearch').value.trim());
  if ($('#historyType').value) params.set('type', $('#historyType').value);
  if ($('#historyFrom').value) params.set('from', $('#historyFrom').value);
  if ($('#historyTo').value) params.set('to', $('#historyTo').value);
  state.history = await api(`/api/history?${params}`);
  const labels = { in: 'Nhập kho', out: 'Xuất kho', borrow: 'Cho mượn', return: 'Trả đồ', adjust: 'Điều chỉnh' };
  $('#historyRows').innerHTML = state.history.length ? state.history.map(tx => {
    const sign = ['in', 'return'].includes(tx.type) ? '+' : tx.type === 'out' ? '−' : '';
    const quantity = tx.type === 'adjust' ? (tx.quantity > 0 ? `+${tx.quantity}` : tx.quantity) : `${sign}${tx.quantity}`;
    return `<tr><td>${esc(tx.date)}<span class="subline">${esc(tx.time)}</span></td>
      <td><span class="pill ${tx.type === 'in' || tx.type === 'return' ? 'good' : tx.type === 'out' ? 'bad' : 'warn'}">${labels[tx.type] || esc(tx.type)}</span></td>
      <td><span class="code">${esc(tx.item_id)}</span><span class="subline">${esc(tx.item_name)}</span></td>
      <td class="numeric">${esc(quantity)}</td><td>${esc(tx.person)}</td><td>${esc(tx.actor || '—')}</td><td>${esc(tx.note || '—')}</td></tr>`;
  }).join('') : '<tr><td colspan="7" class="empty">Chưa có giao dịch phù hợp.</td></tr>';
}

async function refresh() {
  [state.dashboard, state.items, state.loans] = await Promise.all([
    api('/api/dashboard'), api('/api/items'), api('/api/loans')
  ]);
  updateSelects();
  renderDashboard();
  renderItems();
  renderLoans();
}

function formObject(form) {
  return Object.fromEntries(new FormData(form).entries());
}

function numbers(data, keys) {
  for (const key of keys) data[key] = Number(data[key]);
  return data;
}

async function submitForm(form, endpoint, transform = value => value, success = 'Đã lưu dữ liệu.') {
  const data = transform(formObject(form));
  await api(endpoint, { method: 'POST', body: JSON.stringify(data) });
  form.reset();
  setFormDates();
  await refresh();
  showToast(success);
}

function setFormDates() {
  for (const name of ['date', 'borrowDate']) {
    const input = $(`[name="${name}"]`);
    if (input && !input.value) input.value = today();
  }
}

function openItemDialog(item = null) {
  const form = $('#itemForm');
  form.reset();
  $('#itemFormError').textContent = '';
  state.editingItemId = item?.id || null;
  $('#itemDialogTitle').textContent = item ? `Sửa ${item.id}` : 'Thêm mặt hàng';
  $('#itemQtyLabelText').textContent = item ? 'Tổng số lượng sở hữu (không thấp hơn số đang mượn)' : 'Số lượng ban đầu';
  for (const [key, value] of Object.entries(item || {})) {
    const control = form.elements.namedItem(key);
    if (control) control.value = value ?? '';
  }
  if (!item) {
    form.elements.namedItem('category').value = 'Khác';
    form.elements.namedItem('unit').value = 'Cái';
    form.elements.namedItem('location').value = 'Kho chính';
    form.elements.namedItem('totalQty').value = 0;
    form.elements.namedItem('minStock').value = 0;
  }
  $('#itemDialog').showModal();
}

function csvCell(value) {
  let text = String(value ?? '').replace(/"/g, '""');
  if (/^[\s]*[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text}"`;
}

function downloadCsv(filename, headers, rows) {
  const content = '\uFEFF' + [headers, ...rows].map(row => row.map(csvCell).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob([content], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function exportInventory() {
  downloadCsv(`ton-kho-${today()}.csv`, ['Mã', 'Tên', 'Nhóm', 'Đơn vị', 'Vị trí', 'Sở hữu', 'Đang mượn', 'Khả dụng', 'Tối thiểu', 'Ghi chú'],
    state.items.map(i => [i.id, i.name, i.category, i.unit, i.location, i.totalQty, i.borrowedQty, i.availableQty, i.minStock, i.note]));
}

function exportHistory() {
  downloadCsv(`lich-su-kho-${today()}.csv`, ['Ngày', 'Giờ', 'Loại', 'Mã', 'Tên', 'Số lượng', 'Người liên quan', 'Người thao tác', 'Ghi chú'],
    state.history.map(tx => [tx.date, tx.time, tx.type, tx.item_id, tx.item_name, tx.quantity, tx.person, tx.actor, tx.note]));
}

async function loadUsers() {
  state.users = await api('/api/users');
  $('#userRows').innerHTML = state.users.map(user => `<tr><td><strong>${esc(user.username)}</strong></td>
    <td>${user.role === 'admin' ? 'Quản trị viên' : 'Nhân viên'}</td>
    <td><span class="pill ${user.active ? 'good' : 'bad'}">${user.active ? 'Hoạt động' : 'Đã khóa'}</span></td>
    <td>${user.id !== state.user.id ? `<button class="button mini" data-user-active="${user.id}" data-active="${!user.active}">${user.active ? 'Khóa' : 'Mở khóa'}</button>` : 'Tài khoản của bạn'}</td></tr>`).join('');
}

function handleError(error) {
  showToast(error.message || 'Đã xảy ra lỗi.', true);
}

$('#loginForm').addEventListener('submit', async event => {
  event.preventDefault();
  $('#loginError').textContent = '';
  try {
    const data = await api('/api/login', { method: 'POST', body: JSON.stringify(formObject(event.currentTarget)) });
    showApp(data.user);
    await refresh();
  } catch (error) {
    $('#loginError').textContent = error.message;
  }
});

$('#logoutButton').addEventListener('click', async () => {
  try {
    await api('/api/logout', { method: 'POST' });
    showLogin();
  } catch (error) { handleError(error); }
});

$$('.tab').forEach(button => button.addEventListener('click', () => setActiveTab(button.dataset.tab)));
$$('[data-goto]').forEach(button => button.addEventListener('click', () => setActiveTab(button.dataset.goto)));
$$('[data-open-item]').forEach(button => button.addEventListener('click', () => openItemDialog()));
$$('[data-close-dialog]').forEach(button => button.addEventListener('click', () => button.closest('dialog').close()));
$('#itemSearch').addEventListener('input', renderItems);
$('#categoryFilter').addEventListener('change', renderItems);
$('#locationFilter').addEventListener('change', renderItems);
$('#stockFilter').addEventListener('change', renderItems);
$('#loanFilter').addEventListener('change', renderLoans);
$('#exportInventory').addEventListener('click', exportInventory);
$('#exportHistory').addEventListener('click', exportHistory);
$('#resetHistory').addEventListener('click', () => {
  $('#historySearch').value = '';
  $('#historyType').value = '';
  $('#historyFrom').value = '';
  $('#historyTo').value = '';
  loadHistory().catch(handleError);
});
['historySearch', 'historyType', 'historyFrom', 'historyTo'].forEach(id => {
  $(`#${id}`).addEventListener(id === 'historySearch' ? 'input' : 'change', () => loadHistory().catch(handleError));
});

$('#stockInForm').addEventListener('submit', async event => {
  event.preventDefault();
  try { await submitForm(event.currentTarget, '/api/stock/in', data => numbers(data, ['quantity']), 'Đã ghi nhận nhập kho.'); }
  catch (error) { handleError(error); }
});
$('#stockOutForm').addEventListener('submit', async event => {
  event.preventDefault();
  try { await submitForm(event.currentTarget, '/api/stock/out', data => numbers(data, ['quantity']), 'Đã ghi nhận xuất kho.'); }
  catch (error) { handleError(error); }
});
$('#loanForm').addEventListener('submit', async event => {
  event.preventDefault();
  try { await submitForm(event.currentTarget, '/api/loans', data => numbers(data, ['quantity']), 'Đã tạo phiếu mượn.'); }
  catch (error) { handleError(error); }
});
$('#returnForm').addEventListener('submit', async event => {
  event.preventDefault();
  const data = formObject(event.currentTarget);
  const { loanId, ...body } = data;
  try {
    await api(`/api/loans/${encodeURIComponent(loanId)}/returns`, { method: 'POST', body: JSON.stringify(numbers(body, ['quantity'])) });
    $('#returnDialog').close();
    await refresh();
    showToast('Đã xác nhận trả đồ.');
  } catch (error) { handleError(error); }
});

$('#itemForm').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const data = numbers(formObject(form), ['totalQty', 'minStock']);
  const editing = state.editingItemId;
  if (editing) delete data.id;
  try {
    await api(editing ? `/api/items/${encodeURIComponent(editing)}` : '/api/items', {
      method: editing ? 'PATCH' : 'POST',
      body: JSON.stringify(data)
    });
    $('#itemDialog').close();
    await refresh();
    showToast(editing ? 'Đã cập nhật mặt hàng.' : 'Đã thêm mặt hàng.');
  } catch (error) { $('#itemFormError').textContent = error.message; }
});

$('#stocktakeForm').addEventListener('submit', async event => {
  event.preventDefault();
  const data = numbers(formObject(event.currentTarget), ['countedQty']);
  try {
    const result = await api('/api/stocktake', { method: 'POST', body: JSON.stringify(data) });
    event.currentTarget.reset();
    await refresh();
    showToast(result.difference ? `Đã lưu kiểm kê. Chênh lệch: ${result.difference > 0 ? '+' : ''}${result.difference}.` : 'Số kiểm kê khớp với tồn hệ thống.');
  } catch (error) { handleError(error); }
});

$('#userForm').addEventListener('submit', async event => {
  event.preventDefault();
  try {
    await api('/api/users', { method: 'POST', body: JSON.stringify(formObject(event.currentTarget)) });
    event.currentTarget.reset();
    await loadUsers();
    showToast('Đã tạo tài khoản.');
  } catch (error) { handleError(error); }
});

$('#backupButton').addEventListener('click', async () => {
  try {
    const response = await fetch('/api/backup', { credentials: 'same-origin' });
    if (!response.ok) throw new Error((await response.json()).error || 'Không thể tạo bản sao lưu.');
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `backup-kho-${today()}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (error) { handleError(error); }
});

$('#restoreFile').addEventListener('change', async event => {
  const file = event.currentTarget.files[0];
  if (!file) return;
  try {
    if (file.size > 10 * 1024 * 1024) throw new Error('Tệp sao lưu phải nhỏ hơn 10 MB.');
    const backup = JSON.parse(await file.text());
    if (!confirm('Khôi phục sẽ thay thế toàn bộ mặt hàng, phiếu mượn và lịch sử hiện tại. Tài khoản người dùng không bị thay đổi. Bạn có chắc chắn muốn tiếp tục?')) return;
    const result = await api('/api/restore', { method: 'POST', body: JSON.stringify(backup) });
    await refresh();
    showToast(`Đã khôi phục ${result.items} mặt hàng và ${result.transactions} giao dịch.`);
  } catch (error) {
    handleError(error);
  } finally {
    event.currentTarget.value = '';
  }
});

document.addEventListener('click', async event => {
  const quick = event.target.closest('[data-quick]');
  const edit = event.target.closest('[data-edit]');
  const deactivate = event.target.closest('[data-deactivate]');
  const returnButton = event.target.closest('[data-return]');
  const cancel = event.target.closest('[data-cancel-loan]');
  const userToggle = event.target.closest('[data-user-active]');
  try {
    if (quick) {
      const tab = quick.dataset.quick === 'loan' ? 'loans' : 'movements';
      setActiveTab(tab);
      const selector = quick.dataset.quick === 'in' ? '#stockInForm' : quick.dataset.quick === 'out' ? '#stockOutForm' : '#loanForm';
      const form = $(selector);
      if (form?.elements.itemId) form.elements.itemId.value = quick.dataset.id;
      return;
    }
    if (edit) {
      openItemDialog(state.items.find(item => item.id === edit.dataset.edit));
      return;
    }
    if (deactivate && confirm(`Ngừng theo dõi mặt hàng ${deactivate.dataset.deactivate}? Lịch sử sẽ được giữ nguyên.`)) {
      await api(`/api/items/${encodeURIComponent(deactivate.dataset.deactivate)}`, { method: 'DELETE' });
      await refresh();
      showToast('Đã ngừng theo dõi mặt hàng.');
      return;
    }
    if (returnButton) {
      const loan = state.loans.find(row => row.id === returnButton.dataset.return);
      const form = $('#returnForm');
      form.elements.loanId.value = loan.id;
      form.elements.quantity.max = returnButton.dataset.remaining;
      form.elements.quantity.value = returnButton.dataset.remaining;
      form.elements.date.value = today();
      form.elements.person.value = loan.borrower;
      $('#returnDialog').showModal();
      return;
    }
    if (cancel && confirm('Hủy phiếu mượn này? Lịch sử sẽ được lưu và số lượng còn mượn sẽ khả dụng trở lại.')) {
      await api(`/api/loans/${encodeURIComponent(cancel.dataset.cancelLoan)}/cancel`, { method: 'POST', body: '{}' });
      await refresh();
      showToast('Đã hủy phiếu mượn.');
      return;
    }
    if (userToggle) {
      await api(`/api/users/${userToggle.dataset.userActive}/active`, {
        method: 'PATCH', body: JSON.stringify({ active: userToggle.dataset.active === 'true' })
      });
      await loadUsers();
      showToast('Đã cập nhật trạng thái tài khoản.');
    }
  } catch (error) { handleError(error); }
});

async function init() {
  setFormDates();
  try {
    const session = await api('/api/session');
    if (!session.user) return showLogin();
    showApp(session.user);
    await refresh();
  } catch {
    showLogin();
  }
}

init();
