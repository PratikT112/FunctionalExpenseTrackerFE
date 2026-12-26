import { useMemo, useRef, useState } from 'react';
import { expensesApi } from '../../api/expenses';
import { css, T } from '../../styles/tokens';

const REQUIRED_HEADERS = ['date', 'time', 'amount'];

function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        field += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[i + 1] === '\n') i += 1;
      row.push(field);
      if (row.some(value => value.trim())) rows.push(row);
      row = [];
      field = '';
    } else {
      field += char;
    }
  }

  if (field || row.length) {
    row.push(field);
    if (row.some(value => value.trim())) rows.push(row);
  }
  return rows;
}

function clean(value = '') {
  const cleaned = value.trim().replace(/^'/, '');
  return cleaned === '-' ? '' : cleaned;
}

function normalize(value = '') {
  return clean(value).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function parseDate(value = '') {
  const input = clean(value);
  let match = input.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  let date = '';
  if (match) {
    date = `${match[1]}-${match[2].padStart(2, '0')}-${match[3].padStart(2, '0')}`;
  } else {
    match = input.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
    if (match) date = `${match[3]}-${match[2].padStart(2, '0')}-${match[1].padStart(2, '0')}`;
  }
  if (!date) return '';
  const parsed = new Date(`${date}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date ? date : '';
}

function parseTime(value = '') {
  const input = clean(value);
  const twelveHour = input.match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)$/i);
  if (twelveHour) {
    let hours = Number(twelveHour[1]) % 12;
    if (twelveHour[3].toUpperCase() === 'PM') hours += 12;
    return `${String(hours).padStart(2, '0')}:${twelveHour[2]}`;
  }
  const twentyFourHour = input.match(/^([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/);
  return twentyFourHour
    ? `${twentyFourHour[1].padStart(2, '0')}:${twentyFourHour[2]}`
    : '';
}

function parseAmount(value = '') {
  const normalized = clean(value).replace(/[₹,\s]/g, '').replace(/^Rs\.?/i, '');
  const amount = Number(normalized);
  return Number.isFinite(amount) && amount > 0 ? String(amount) : '';
}

function expenseTypeFromTags(tags) {
  const tagValues = normalize(tags).split(/\s+/);
  const isFamily = tagValues.includes('family');
  const isPersonal = tagValues.includes('personal');
  if (isFamily === isPersonal) return '';
  return isFamily ? 'FAMILY' : 'PERSONAL';
}

function expenseNecessityFromTags(tags){
  const tagValues = normalize(tags).split(/\s+/);
  const isNecessary = tagValues.includes('necessary');
  const isUnnecessary = tagValues.includes('unnecessary');
  if (isNecessary === isUnnecessary) return '';
  return isNecessary ? 'NECESSARY' : 'UNNECESSARY';
}

function similarity(left, right) {
  const leftText = normalize(left);
  const rightText = normalize(right);
  if (!leftText || !rightText) return 0;
  if (leftText === rightText) return 1;

  const leftTokens = new Set(leftText.split(/\s+/));
  const rightTokens = new Set(rightText.split(/\s+/));
  const overlap = [...leftTokens].filter(token => rightTokens.has(token)).length;
  const tokenScore = overlap / Math.max(leftTokens.size, rightTokens.size);
  const leftNumbers = leftText.match(/\d+/g) || [];
  const rightNumbers = rightText.match(/\d+/g) || [];
  if (leftNumbers.length && rightNumbers.length &&
      !leftNumbers.some(number => rightNumbers.includes(number))) return 0;
  const numberScore = leftNumbers.length && rightNumbers.length ? 0.4 : 0;
  return Math.min(1, tokenScore * (numberScore ? 0.6 : 1) + numberScore);
}

function resolveMatch(value, options, getName, threshold = 0.6) {
  if (!clean(value)) return '';
  const ranked = options
    .map(option => ({ option, score: similarity(value, getName(option)) }))
    .sort((a, b) => b.score - a.score);
  if (!ranked.length || ranked[0].score < threshold) return '';
  if (ranked[1] && ranked[0].score - ranked[1].score < 0.08) return '';
  return ranked[0].option;
}

function findHeaderIndex(rows) {
  return rows.findIndex(row => {
    const headers = row.map(normalize);
    return REQUIRED_HEADERS.every(required => headers.includes(required));
  });
}

function valueFor(row, headers, ...names) {
  const index = headers.findIndex(header => names.includes(header));
  return index < 0 ? '' : row[index] || '';
}

function makePreviewRows(text, paymentMethods, categories) {
  const records = parseCsv(text.replace(/^\uFEFF/, ''));
  const headerIndex = findHeaderIndex(records);
  if (headerIndex < 0) {
    throw new Error('Could not find a header row containing Date, Time, and Amount.');
  }

  const headers = records[headerIndex].map(normalize);
  let skippedCount = 0;
  const rows = records.slice(headerIndex + 1).flatMap((record, index) => {
    const expenseFlag = clean(valueFor(record, headers, 'expense'));
    if (!/^yes$/i.test(expenseFlag)) {
      skippedCount += 1;
      return [];
    }

    const account = clean(valueFor(record, headers, 'account', 'payment method'));
    const categoryText = clean(valueFor(record, headers, 'category'));
    const tags = clean(valueFor(record, headers, 'tags'));
    const matchedCategory = resolveMatch(categoryText, categories, item => item.categoryName, 0.62)
      || resolveMatch(tags, categories, item => item.categoryName, 0.62);
    const matchedPayment = resolveMatch(account, paymentMethods, item => item.paymentName, 0.6);

    return [{
      id: `${headerIndex + index + 2}-${index}`,
      sourceRow: headerIndex + index + 2,
      date: parseDate(valueFor(record, headers, 'date')),
      time: parseTime(valueFor(record, headers, 'time')),
      amount: parseAmount(valueFor(record, headers, 'amount')),
      necessity: expenseNecessityFromTags(tags),
      expenseType: expenseTypeFromTags(tags),
      paymentMethodId: matchedPayment?.paymentId || '',
      categoryId: matchedCategory?.categoryId || '',
      tags,
      note: clean(valueFor(record, headers, 'note')),
      status: 'pending',
      error: '',
    }];
  });

  if (!rows.length) {
    throw new Error('No expense rows found. Check that the CSV has rows marked Expense = Yes.');
  }
  return { rows, skippedCount };
}

const inputStyle = {
  ...css.input,
  minWidth: '100px',
  padding: '7px 8px',
  fontSize: '12px',
};
const selectStyle = { ...css.select, minWidth: '140px', padding: '7px 8px', fontSize: '12px' };
const columns = '94px 76px 92px 140px 120px minmax(150px, 1fr) minmax(150px, 1fr) minmax(120px, 1fr) minmax(150px, 1.2fr)';

export function ImportView({ categories = [], paymentMethods = [], isMobile = false, onImportComplete }) {
  const fileInput = useRef(null);
  const [fileName, setFileName] = useState('');
  const [rows, setRows] = useState([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  const readyCount = useMemo(() => rows.filter(row =>
    row.status !== 'imported' && row.date && row.note.trim() &&
    Number(row.amount) > 0 && row.paymentMethodId && row.categoryId &&
    row.necessity && row.expenseType
  ).length, [rows]);

  const updateRow = (id, field, value) => {
    setRows(current => current.map(row => row.id === id
      ? { ...row, [field]: value, error: '', status: row.status === 'imported' ? row.status : 'pending' }
      : row));
  };

  const handleFile = async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setFileName(file.name);
    setRows([]);
    setError('');
    setNotice('');
    try {
      const { rows: parsedRows, skippedCount: skipped } =
        makePreviewRows(await file.text(), paymentMethods, categories);
      setRows(parsedRows);
      setNotice(`${parsedRows.length} expense row${parsedRows.length === 1 ? '' : 's'} ready to review${skipped ? ` · ${skipped} non-expense row${skipped === 1 ? '' : 's'} skipped` : ''}.`);
    } catch (parseError) {
      setError(parseError.message || 'Unable to read this CSV file.');
    } finally {
      event.target.value = '';
    }
  };

  const submitRows = async () => {
    const pendingRows = rows.filter(row => row.status !== 'imported');
    const invalidRows = pendingRows.filter(row =>
      !row.date || !row.note.trim() || !(Number(row.amount) > 0) ||
      !row.paymentMethodId || !row.categoryId || !row.necessity || !row.expenseType
    );
    if (invalidRows.length) {
      setError(`Complete Date, Note, Amount, Necessity, Expense for, Payment method, and Category for each row. ${invalidRows.length} row${invalidRows.length === 1 ? '' : 's'} need attention.`);
      return;
    }

    setIsSubmitting(true);
    setError('');
    setNotice('');
    const expenses = pendingRows.map(row => {
      const localDateTime = row.time ? `${row.date}T${row.time}:00` : null;
      return {
        description: row.note.trim(),
        categoryName: categories.find(category => category.categoryId === row.categoryId)?.categoryName || '',
        paymentMethodId: row.paymentMethodId,
        amount: Number(row.amount),
        necessity: row.necessity,
        expenseType: row.expenseType,
        expDt: row.date,
        ...(localDateTime ? { createdAt: localDateTime } : {}),
      };
    });

    let requestErrorMessage = '';
    try {
      await expensesApi.createBulk(expenses);
    } catch (err) {
      requestErrorMessage = err?.message || String(err) || 'Bulk import failed';
    } finally {
      setIsSubmitting(false);
    }

    const pendingIds = new Set(pendingRows.map(row => row.id));
    if (requestErrorMessage) {
      setRows(current => current.map(row =>
        pendingIds.has(row.id) ? { ...row, status: 'failed', error: requestErrorMessage } : row
      ));
      setError(`Import failed: ${requestErrorMessage}`);
      return;
    }

    setRows(current => current.map(row =>
      pendingIds.has(row.id) ? { ...row, status: 'imported', error: '' } : row
    ));
    setNotice(`${pendingRows.length} expense${pendingRows.length === 1 ? '' : 's'} imported successfully.`);
    try {
      await onImportComplete?.();
    } catch (refreshError) {
      setError(`Expenses imported, but refreshing the list failed: ${refreshError.message || 'Unknown error'}`);
    }
  };

  const cellStyle = { padding: '8px 6px', minWidth: 0 };

  return (
    <div style={{ ...css.content, padding: isMobile ? '16px 14px 80px' : '24px 28px' }}>
      <div style={{ ...css.sectionHeader, alignItems: 'flex-start', gap: '16px', flexWrap: 'wrap' }}>
        <div>
          <h1 style={css.pageTitle}>Import expenses</h1>
          <p style={{ ...css.pageSubtitle, marginTop: '6px' }}>
            Upload a CSV statement, review the field matches, and import the expense rows.
          </p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
          <input ref={fileInput} type="file" accept=".csv,text/csv" onChange={handleFile} style={{ display: 'none' }} />
          <button style={css.btnGhost} onClick={() => fileInput.current?.click()} disabled={isSubmitting}>
            Choose CSV file
          </button>
          <button style={{ ...css.btnPrimary, opacity: readyCount && !isSubmitting ? 1 : 0.55 }}
            onClick={submitRows} disabled={!readyCount || isSubmitting}>
            {isSubmitting ? 'Importing…' : `Import ${readyCount} expense${readyCount === 1 ? '' : 's'}`}
          </button>
        </div>
      </div>

      <div style={{ ...css.summaryCard, padding: '14px 18px', marginBottom: '16px' }}>
        <div style={{ color: T.text, fontSize: '13px' }}>
          {fileName || 'No CSV selected'}
          {rows.length > 0 && <span style={{ color: T.textMuted }}> · {rows.length} expense rows</span>}
        </div>
        <div style={{ color: T.textMuted, fontSize: '11px', marginTop: '5px' }}>
          Date becomes the expense date; Date + Time is sent as the creation time. Rows marked Expense = No are skipped.
          Tags containing #Family or #Personal prefill Expense for; choose Necessity for each row.
        </div>
      </div>

      {(error || notice) && (
        <div role={error ? 'alert' : 'status'} style={{
          padding: '10px 14px', borderRadius: '6px', marginBottom: '14px', fontSize: '12px',
          color: error ? T.danger : T.success,
          backgroundColor: error ? T.dangerDim : T.success + '18',
          border: `1px solid ${error ? T.dangerDim : T.success + '55'}`,
        }}>
          {error || notice}
        </div>
      )}

      {rows.length > 0 ? (
        <div style={{ overflowX: 'auto', border: `1px solid ${T.border}`, borderRadius: '8px', backgroundColor: T.surface }}>
          <div style={{ minWidth: '1400px' }}>
            <div style={{
              display: 'grid', gridTemplateColumns: columns, gap: '6px', padding: '10px 12px',
              color: T.textMuted, fontSize: '10px', textTransform: 'uppercase',
              letterSpacing: '0.05em', borderBottom: `1px solid ${T.border}`,
            }}>
              {['Date', 'Time', 'Amount', 'Necessity', 'Expense for', 'Payment method', 'Category', 'Tags', 'Note'].map(label =>
                <div key={label} style={cellStyle}>{label}</div>
              )}
            </div>
            {rows.map(row => (
              <div key={row.id} style={{
                display: 'grid', gridTemplateColumns: columns, gap: '6px', alignItems: 'start',
                padding: '8px 12px', borderBottom: `1px solid ${T.border}`,
                opacity: row.status === 'imported' ? 0.6 : 1,
              }}>
                <div style={cellStyle}><input aria-label={`Date row ${row.sourceRow}`} style={inputStyle} type="date" value={row.date} onChange={event => updateRow(row.id, 'date', event.target.value)} /></div>
                <div style={cellStyle}><input aria-label={`Time row ${row.sourceRow}`} style={inputStyle} type="time" value={row.time} onChange={event => updateRow(row.id, 'time', event.target.value)} /></div>
                <div style={cellStyle}><input aria-label={`Amount row ${row.sourceRow}`} style={inputStyle} type="number" min="0" step="any" value={row.amount} onChange={event => updateRow(row.id, 'amount', event.target.value)} /></div>
                <div style={cellStyle}>
                  <select aria-label={`Necessity row ${row.sourceRow}`} style={selectStyle} value={row.necessity}
                    onChange={event => updateRow(row.id, 'necessity', event.target.value)}>
                    <option value="">Select necessity</option>
                    <option value="NECESSARY">Necessary</option>
                    <option value="UNNECESSARY">Unnecessary</option>
                  </select>
                </div>
                <div style={cellStyle}>
                  <select aria-label={`Expense for row ${row.sourceRow}`} style={selectStyle} value={row.expenseType}
                    onChange={event => updateRow(row.id, 'expenseType', event.target.value)}>
                    <option value="">Select person</option>
                    <option value="FAMILY">Family</option>
                    <option value="PERSONAL">Personal</option>
                  </select>
                </div>
                <div style={cellStyle}>
                  <select aria-label={`Payment method row ${row.sourceRow}`} style={selectStyle} value={row.paymentMethodId}
                    onChange={event => updateRow(row.id, 'paymentMethodId', event.target.value)}>
                    <option value="">Select method</option>
                    {paymentMethods.map(method => <option key={method.paymentId} value={method.paymentId}>{method.paymentName}</option>)}
                  </select>
                </div>
                <div style={cellStyle}>
                  <select aria-label={`Category row ${row.sourceRow}`} style={selectStyle} value={row.categoryId}
                    onChange={event => updateRow(row.id, 'categoryId', event.target.value)}>
                    <option value="">Select category</option>
                    {categories.map(category => <option key={category.categoryId} value={category.categoryId}>{category.categoryName}</option>)}
                  </select>
                </div>
                <div style={cellStyle}><input aria-label={`Tags row ${row.sourceRow}`} style={inputStyle} value={row.tags} onChange={event => updateRow(row.id, 'tags', event.target.value)} /></div>
                <div style={cellStyle}>
                  <input aria-label={`Note row ${row.sourceRow}`} style={inputStyle} value={row.note} onChange={event => updateRow(row.id, 'note', event.target.value)} />
                  {row.status === 'imported' && <div style={{ color: T.success, fontSize: '10px', marginTop: '4px' }}>Imported</div>}
                  {row.error && <div title={row.error} style={{ color: T.danger, fontSize: '10px', marginTop: '4px' }}>{row.error}</div>}
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <div style={css.emptyState}>
          <div style={css.emptyStateTitle}>Choose a CSV statement to preview expenses</div>
          <div style={css.emptyStateHint}>CSV headers should include Date, Time, and Amount.</div>
        </div>
      )}
    </div>
  );
}
