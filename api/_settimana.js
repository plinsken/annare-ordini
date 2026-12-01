// Orders are named by the day they close (YYYY-MM-DD), Europe/Rome: every Friday at 16:00 (everything),
// and every Tuesday at 17:00 (only the categories in prodotti.json "martedi", arriving Wednesday).
const TZ = 'Europe/Rome', ORA = { 2: 17, 5: 16 };
const GIORNI = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 0 };
const fmt = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const fmtOff = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, timeZoneName: 'longOffset' });
const iso = ms => new Date(ms).toISOString().slice(0, 10);

// The next close on weekday `g` (5 Friday, 2 Tuesday) at or after `ora`.
function prossimo(ora, g) {
  const p = Object.fromEntries(fmt.formatToParts(ora).map(x => [x.type, x.value]));
  let giorni = (g - GIORNI[p.weekday] + 7) % 7;
  if (giorni === 0 && Number(p.hour) >= ORA[g]) giorni = 7;
  return iso(Date.UTC(+p.year, +p.month - 1, +p.day + giorni));
}
export const settimanaDi = ora => prossimo(ora, 5);
export const martediDi = ora => prossimo(ora, 2);
const dow = s => new Date(s + 'T12:00:00Z').getUTCDay();
export const giorno = s => (dow(s) === 2 ? 'martedì' : 'venerdì');

export function scadenza(settimana) {
  const [y, m, d] = settimana.split('-').map(Number);
  // DST changes on Sunday nights, so the offset at noon holds at the closing hour.
  const off = fmtOff.formatToParts(new Date(Date.UTC(y, m - 1, d, 12))).find(x => x.type === 'timeZoneName').value;
  const [, segno, hh, mm = '0'] = /GMT([+-])(\d\d):?(\d\d)?/.exec(off) || [, '+', '0'];
  const minuti = (segno === '-' ? -1 : 1) * (Number(hh) * 60 + Number(mm));
  return new Date(Date.UTC(y, m - 1, d, ORA[dow(settimana)] ?? 16) - minuti * 60000);
}

export const dataBreve = settimana => settimana.slice(8, 10) + '/' + settimana.slice(5, 7);
export const settimanaDopo = settimana => iso(Date.parse(settimana + 'T00:00:00Z') + 7 * 864e5);
