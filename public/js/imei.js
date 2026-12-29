// IMEI fields that work with a barcode reader, which types the digits and presses Enter.

// An IMEI has 15 digits and its last one is a Luhn check digit, so a box's product barcode (EAN) or serial number is told apart.
export function isValidImei(text) {
  const digits = String(text || '').replace(/\s/g, '');
  if (!/^\d{15}$/.test(digits)) return false;
  let sum = 0;
  for (let index = 0; index < 15; index++) {
    let digit = Number(digits[14 - index]);
    if (index % 2 === 1) digit = digit * 2 > 9 ? digit * 2 - 9 : digit * 2;
    sum += digit;
  }
  return sum % 10 === 0;
}

const imeiWarning = (text) => {
  const digits = String(text || '').replace(/\s/g, '');
  if (!digits || isValidImei(digits)) return '';
  if (!/^\d+$/.test(digits)) return 'Un IMEI solo lleva números.';
  if (digits.length !== 15) return `Un IMEI tiene 15 cifras y aquí hay ${digits.length}: quizá es otro código de la caja.`;
  return 'Este número no es un IMEI válido: revísalo o léelo otra vez.';
};

// Enter (what the reader sends at the end) moves to the next field instead of sending the form,
// and a note under the field says when the number does not look like an IMEI. It never blocks saving.
export function attachImeiField(input) {
  if (!input) return;
  const note = document.createElement('div');
  note.className = 'hint imei-note';
  input.after(note);
  const check = () => { note.textContent = imeiWarning(input.value); };
  input.addEventListener('change', check);
  input.addEventListener('blur', check);
  input.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    check();
    const fields = [...input.form?.elements || []].filter(element => !element.disabled && element.type !== 'hidden' && element.offsetParent);
    fields[fields.indexOf(input) + 1]?.focus();
  });
}
