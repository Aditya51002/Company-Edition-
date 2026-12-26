// Minimal RFC 4180-style CSV: comma separator, double-quoted fields ("" escapes a quote), CRLF or LF.

export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  const input = text.replace(/^\uFEFF/, '');

  for (let i = 0; i < input.length; i += 1) {
    const char = input[i];
    if (quoted) {
      if (char === '"' && input[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        field += char;
      }
    } else if (char === '"' && field === '') {
      quoted = true;
    } else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && input[i + 1] === '\n') i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += char;
    }
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((cells) => cells.some((cell) => cell.trim() !== ''));
}

export function toCsv(rows) {
  const passwordColumns = (rows[0] || []).map((column) => /password$/i.test(String(column ?? '')));
  const escape = (value, preservePassword) => {
    let text = String(value ?? '');
    // Spreadsheet apps execute cells beginning with formula markers. Credentials
    // must stay byte-for-byte unchanged so a downloaded temporary password works.
    if (!preservePassword && /^\s*[=+\-@]/.test(text)) text = `'${text}`;
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  return `${rows.map((row, rowIndex) => row.map((value, columnIndex) => escape(value, rowIndex > 0 && passwordColumns[columnIndex])).join(',')).join('\r\n')}\r\n`;
}

export const EMPLOYEE_CSV_COLUMNS = ['name', 'loginId', 'email', 'orgRole', 'departments'];
const ORG_ROLES = ['employee', 'dept_manager', 'org_admin', 'org_owner'];
const LOGIN_ID_PATTERN = /^[a-z0-9._-]{3,40}$/;
const EMAIL_PATTERN = /^\S+@\S+\.\S+$/;
export const MAX_IMPORT_ROWS = 500;

/**
 * Header row: name,loginId,email,orgRole,departments (any order, case-insensitive; email/orgRole/departments optional).
 * departments are separated by ";". Returns { error } or { rows: [{ line, name, loginId, email, orgRole, departments, errors }] }.
 * The server re-validates everything; this is only the preview.
 */
export function parseEmployeeCsv(text) {
  const [header, ...body] = parseCsv(text);
  if (!header) return { error: 'The file is empty.' };
  const columns = header.map((cell) => cell.trim().toLowerCase());
  // Keyed by lower-case column name.
  const index = Object.fromEntries(EMPLOYEE_CSV_COLUMNS.map((name) => [name.toLowerCase(), columns.indexOf(name.toLowerCase())]));
  if (index.name < 0 || index.loginid < 0) {
    return { error: 'The header row must include name and loginId (optional: email, orgRole, departments).' };
  }
  if (body.length > MAX_IMPORT_ROWS) return { error: `At most ${MAX_IMPORT_ROWS} rows per import.` };

  const cell = (cells, name) => (index[name] >= 0 ? (cells[index[name]] || '').trim() : '');
  const seenLoginIds = new Set();
  const seenEmails = new Set();
  const rows = body.map((cells, i) => {
    const row = {
      line: i + 2, // header is line 1
      name: cell(cells, 'name'),
      loginId: cell(cells, 'loginid').toLowerCase(),
      email: cell(cells, 'email').toLowerCase(),
      orgRole: cell(cells, 'orgrole') || 'employee',
      departments: cell(cells, 'departments').split(';').map((d) => d.trim()).filter(Boolean),
      errors: [],
    };
    if (!row.name || row.name.length > 100) row.errors.push('Name is required (max 100 characters)');
    if (!LOGIN_ID_PATTERN.test(row.loginId)) row.errors.push('Login ID must be 3-40 lowercase letters, numbers, dots, dashes or underscores');
    else if (seenLoginIds.has(row.loginId)) row.errors.push('Duplicate login ID in this file');
    // Length first: the pattern is very slow on long input. The server enforces the same 254.
    if (row.email && (row.email.length > 254 || !EMAIL_PATTERN.test(row.email))) row.errors.push('Invalid email');
    else if (row.email && seenEmails.has(row.email)) row.errors.push('Duplicate email in this file');
    if (!ORG_ROLES.includes(row.orgRole)) row.errors.push('orgRole must be employee, dept_manager, org_admin or org_owner');
    seenLoginIds.add(row.loginId);
    if (row.email) seenEmails.add(row.email);
    return row;
  });
  return { rows };
}
