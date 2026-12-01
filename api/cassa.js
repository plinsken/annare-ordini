// Chiusura cassa (Gabriele's end-of-shift form, now behind the staff login).
// POST: a person with the cassa right sends one shift's closing for one of their shops. Sending the same shop, day and
//   shift again replaces it; if it had already been emailed it goes out again, marked "corretta".
// GET (Vercel cron, Bearer CRON_SECRET, every night): one email to ORDINI_A with every closing not emailed yet, or "nessuna".
// POST {prova: true} (Gabriele, prova only): runs the nightly email now and returns its text (prova never emails).
import { timingSafeEqual } from 'node:crypto';
import prodotti from '../public/prodotti.json' with { type: 'json' };
import { entrata, sha } from './_sessioni.js';
import { sito } from './_sito.js';
import { invia } from './_email.js';
import { registra } from './_registro.js';
import { adesso } from './richieste.js';
import { q } from './_db.js';

const TURNI = ['Pranzo', 'Sera'], MAX = 100000000;   // amounts in cents, up to €1,000,000
const giornoRoma = ora => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(ora);   // YYYY-MM-DD
const sposta = (giorno, n) => new Date(Date.parse(giorno + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
// Euros from the phone to cents. null = left empty, NaN = not a valid amount.
const cent = v => v === null || v === undefined || v === '' ? null : typeof v === 'number' && v >= 0 && v * 100 <= MAX ? Math.round(v * 100) : NaN;
const no = errore => ({ errore });

export function valida(b, oggi, catalogo = prodotti) {
  if (!b || typeof b !== 'object') return no('Chiusura non valida.');
  if (!catalogo.sedi.includes(b.sede)) return no('Scegli la sede.');
  const t = typeof b.giorno === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(b.giorno) ? Date.parse(b.giorno + 'T00:00:00Z') : NaN;
  if (!Number.isFinite(t) || new Date(t).toISOString().slice(0, 10) !== b.giorno || b.giorno > sposta(oggi, 1) || b.giorno < sposta(oggi, -7))
    return no('Controlla la data: al massimo una settimana fa.');
  if (!TURNI.includes(b.turno)) return no('Scegli il turno.');
  const coperti = b.coperti === null || b.coperti === undefined || b.coperti === '' ? null : b.coperti;
  if (coperti !== null && !(Number.isInteger(coperti) && coperti >= 0 && coperti <= 5000)) return no('Controlla i coperti.');
  const pag = b.pagamenti ?? {};
  if (typeof pag !== 'object' || Object.keys(pag).some(k => !catalogo.pagamenti.includes(k))) return no("Un pagamento non è più in lista. Aggiorna l'app.");
  const importi = { incasso: cent(b.incasso), fisc: cent(b.fisc), cassa: cent(b.cassa), pagamenti: catalogo.pagamenti.map(k => [k, cent(pag[k])]) };
  if ([importi.incasso, importi.fisc, importi.cassa, ...importi.pagamenti.map(p => p[1])].some(Number.isNaN))
    return no('Controlla gli importi: scrivi solo numeri, con la virgola per i centesimi.');
  if (importi.incasso === null) return no("Manca l'incasso.");
  if (importi.cassa === null) return no('Mancano i contanti in cassa.');
  return { sede: b.sede, giorno: b.giorno, turno: b.turno, coperti, importi, nota: String(b.nota ?? '').trim().slice(0, 500) };
}

// Same sums as Gabriele's form, in cents: expected cash = takings minus electronic payments.
export function totali(i) {
  const el = i.pagamenti.reduce((a, [, v]) => a + (v ?? 0), 0);
  return { el, diff: i.fisc === null ? null : i.incasso - i.fisc, tot: i.incasso - el, dc: i.cassa - (i.incasso - el) };
}
const euro = c => c === null ? '' : (c / 100).toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const segno = c => c === null ? '' : (c > 0 ? '+' : '') + euro(c);
const giornoLungo = g => new Date(g + 'T12:00:00Z').toLocaleDateString('it-IT', { weekday: 'long', day: '2-digit', month: '2-digit', timeZone: 'UTC' });

export function scheda(c) {
  const i = c.importi, t = totali(i);
  return [`${c.sede.toUpperCase()} · ${giornoLungo(c.giorno)} · ${c.turno}${c.modificata ? ' (CORRETTA)' : ''}`, `Inviata da: ${c.nome}`,
    `Coperti: ${c.coperti ?? ''}`, '', `A) Incasso: ${euro(i.incasso)}`, `B) Chiusura fiscale: ${euro(i.fisc)}`, `Differenza A-B: ${segno(t.diff)}`, '',
    ...i.pagamenti.map(([k, v]) => `${k}: ${euro(v)}`), `Totale elettronici: ${euro(t.el)}`, '',
    `Tot (contanti attesi): ${euro(t.tot)}`, `In cassa: ${euro(i.cassa)}`, `Differenza cassa: ${segno(t.dc)}`, '', `Note: ${c.nota}`].join('\n');
}

// The nightly email. Closings are claimed first so two runs can't both send them; a failed send puts them back for tomorrow.
export async function notte(ora) {
  const prese = (await q(`UPDATE cassa c SET email_inviata = now() FROM persone p WHERE p.id = c.persona_id AND c.email_inviata IS NULL
    RETURNING c.id, c.sede, c.giorno::text AS giorno, c.turno, c.coperti, c.importi, c.nota, c.modificata, p.nome`))
    .sort((a, b) => (a.giorno + a.sede + a.turno).localeCompare(b.giorno + b.sede + b.turno));
  // "Nessuna" only when nothing went out in the last 12 hours, so a second run the same night stays quiet.
  if (!prese.length && (await q(`SELECT 1 FROM cassa WHERE email_inviata > now() - interval '12 hours' LIMIT 1`)).length)
    return { chiusure: 0, email: false, testo: '' };
  const giorni = [...new Set(prese.map(c => c.giorno.slice(8, 10) + '/' + c.giorno.slice(5, 7)))];
  const subject = prese.length ? `Chiusure cassa: ${giorni.join(', ')}` : 'Chiusure cassa: nessuna ricevuta';
  const text = prese.length ? prese.map(scheda).join('\n\n--------------------\n\n') + '\n' : `Nessuna chiusura cassa ricevuta dall'ultima email.\n`;
  const ok = await invia({ subject, text, chiave: 'cassa-' + giornoRoma(ora) + '-' + (prese.map(c => c.id).join('.') || 'nessuna') });
  if (ok === false && prese.length) {
    await q(`UPDATE cassa SET email_inviata = NULL WHERE id = ANY($1::int[])`, [prese.map(c => c.id)]);
    await registra(null, 'email-fallita', { cassa: prese.map(c => c.id) });
  }
  return { chiusure: prese.length, email: ok === true, testo: subject + '\n\n' + text };
}

const uguale = (a, b) => timingSafeEqual(Buffer.from(sha(a), 'hex'), Buffer.from(sha(b), 'hex'));

export default async function handler(req, res) {
  if (req.method === 'GET') {
    res.setHeader('Cache-Control', 'no-store');
    const segreto = process.env.CRON_SECRET || '';
    if (!sito()) return res.status(503).end();
    if (segreto.length < 16 || !uguale(String(req.headers.authorization ?? ''), 'Bearer ' + segreto)) return res.status(401).end();
    const { chiusure, email } = await notte(new Date());
    return res.status(200).json({ chiusure, email });
  }
  if (req.method !== 'POST') return res.status(405).end();
  if (req.body?.prova === true) {
    const e = await entrata(req, res, 'approva');
    if (!e) return;
    if (!e.s.prova) return res.status(404).end();
    return res.status(200).json(await notte(adesso()));
  }
  const e = await entrata(req, res, 'cassa');
  if (!e) return;
  const v = valida(req.body, giornoRoma(adesso()));
  if (v.errore) return res.status(400).json(v);
  if (e.persona.sedi && !e.persona.sedi.includes(v.sede)) return res.status(403).json(no('Non puoi fare la chiusura per questa sede.'));
  const [r] = await q(`INSERT INTO cassa (persona_id, sede, giorno, turno, coperti, importi, nota) VALUES ($1, $2, $3, $4, $5, $6, $7)
    ON CONFLICT (sede, giorno, turno) DO UPDATE SET persona_id = EXCLUDED.persona_id, coperti = EXCLUDED.coperti, importi = EXCLUDED.importi,
      nota = EXCLUDED.nota, modificata = CASE WHEN cassa.email_inviata IS NOT NULL THEN now() ELSE cassa.modificata END, email_inviata = NULL
    RETURNING id, (xmax <> 0) AS sostituita`, [e.persona.id, v.sede, v.giorno, v.turno, v.coperti, JSON.stringify(v.importi), v.nota]);
  await registra(e.persona.id, r.sostituita ? 'cassa-sostituita' : 'cassa-inviata', { cassa: r.id });
  return res.status(200).json({ id: r.id, sostituita: r.sostituita });
}
