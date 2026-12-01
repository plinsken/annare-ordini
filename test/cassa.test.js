import test from 'node:test';
import assert from 'node:assert/strict';
import { chiama } from './_http.js';
import { dbProva } from './_db.js';
import { conSessione } from './_flussi.js';
import { q } from '../api/_db.js';
import cassa, { valida, totali, notte } from '../api/cassa.js';
import persone from '../api/persone.js';
import sessione from '../api/sessione.js';

await dbProva();
globalThis.__ora = () => new Date('2026-12-01T22:30:00Z');   // 23:30 in Rome
const g = await conSessione('Gabriele', 'admin');
const anna = await conSessione('Anna'), bruno = await conSessione('Bruno');
await q(`UPDATE persone SET puo_cassa = true, sedi = '{Bianconi}' WHERE id = $1`, [anna.id]);

const chiusura = (x = {}) => ({ sede: 'Bianconi', giorno: '2026-12-01', turno: 'Sera', coperti: 85, incasso: 1845.56, fisc: 1845,
  pagamenti: { 'Pos 1': 900, Satispay: 45.56 }, cassa: 905, nota: 'versati 500 in banca', ...x });
const invia = (chi, x) => chiama(cassa, 'POST', chiusura(x), {}, chi.jar);

let email = [];
function produzione(fallisce = false) {
  Object.assign(process.env, { VERCEL_ENV: 'production', RESEND_API_KEY: 're_x', ORDINI_DA: 'Ordini <o@x.it>', ORDINI_A: 'g@x.it' });
  globalThis.fetch = async (url, o) => { if (fallisce) return { ok: false, status: 500, text: async () => 'no' }; email.push({ ...JSON.parse(o.body), chiave: o.headers['Idempotency-Key'] }); return { ok: true }; };
}
const sviluppo = () => { process.env.VERCEL_ENV = 'development'; };

test('sums in cents match the paper form', () => {
  const v = valida(chiusura(), '2026-12-01');
  assert.deepEqual(totali(v.importi), { el: 94556, diff: 56, tot: 90000, dc: 500 });
  assert.equal(v.importi.pagamenti.length, 6, 'every payment type, empty ones as null');
  assert.match(valida(chiusura({ incasso: -1 }), '2026-12-01').errore, /importi/);
  assert.match(valida(chiusura({ incasso: '12' }), '2026-12-01').errore, /importi/, 'numbers only, never strings');
  assert.match(valida(chiusura({ incasso: null }), '2026-12-01').errore, /incasso/);
  assert.match(valida(chiusura({ cassa: '' }), '2026-12-01').errore, /contanti/);
  assert.match(valida(chiusura({ giorno: '2026-11-23' }), '2026-12-01').errore, /data/, 'older than a week');
  assert.match(valida(chiusura({ giorno: '2026-12-03' }), '2026-12-01').errore, /data/, 'future');
  assert.match(valida(chiusura({ giorno: '2026-02-30' }), '2026-12-01').errore, /data/);
  assert.match(valida(chiusura({ turno: 'Notte' }), '2026-12-01').errore, /turno/);
  assert.match(valida(chiusura({ pagamenti: { Bitcoin: 1 } }), '2026-12-01').errore, /pagamento/);
  assert.match(valida(chiusura({ coperti: 2.5 }), '2026-12-01').errore, /coperti/);
});

test('only people with the cassa right, only for their shops', async () => {
  assert.equal((await invia(bruno)).code, 403, 'no right');
  assert.equal((await invia(anna, { sede: 'Regina Margherita' })).code, 403, 'not her shop');
  assert.equal((await chiama(cassa, 'POST', chiusura(), { origin: 'https://evil.example' }, anna.jar)).code, 403, 'other origin');
  assert.equal((await chiama(sessione, 'GET', undefined, {}, anna.jar)).body.cassa, true);
  const r = await invia(anna);
  assert.equal(r.code, 200);
  assert.equal(r.body.sostituita, false);
  const [c] = await q(`SELECT persona_id, importi FROM cassa WHERE id = $1`, [r.body.id]);
  assert.equal(c.persona_id, anna.id);
  assert.equal(c.importi.incasso, 184556);
  assert.equal((await invia(g, { sede: 'Regina Margherita', turno: 'Pranzo' })).code, 200, 'Gabriele can for every shop');
});

test('one email a night with every new closing; a replaced one comes again marked CORRETTA', async () => {
  produzione();
  const r = await notte(new Date('2026-12-02T03:00:00Z'));
  assert.equal(r.chiusure, 2);
  assert.equal(email.length, 1);
  assert.equal(email[0].subject, 'Chiusure cassa: 01/12');
  assert.deepEqual(email[0].to, ['g@x.it']);
  const t = email[0].text;
  assert.ok(t.indexOf('BIANCONI') < t.indexOf('REGINA MARGHERITA'));
  assert.match(t, /Inviata da: Anna/);
  assert.match(t, /A\) Incasso: 1845,56/);
  assert.match(t, /Differenza A-B: \+0,56/);
  assert.match(t, /Tot \(contanti attesi\): 900,00/);
  assert.match(t, /Differenza cassa: \+5,00/);
  assert.match(t, /Note: versati 500 in banca/);
  assert.doesNotMatch(t, /CORRETTA/);

  email = [];
  assert.deepEqual((await notte(new Date('2026-12-02T03:01:00Z'))).chiusure, 0);
  assert.equal(email.length, 0, 'a second run the same night sends nothing');

  sviluppo();
  const s = await invia(anna, { cassa: 900 });
  assert.equal(s.body.sostituita, true);
  produzione();
  await notte(new Date('2026-12-03T03:00:00Z'));
  assert.equal(email.length, 1);
  assert.match(email[0].text, /BIANCONI · martedì 01\/12 · Sera \(CORRETTA\)/);
  assert.match(email[0].text, /Differenza cassa: 0,00/);
  assert.doesNotMatch(email[0].text, /REGINA/, 'only what is new');
  sviluppo();
});

test('nothing new: "nessuna ricevuta"; a failed send keeps closings for the next night', async () => {
  await q(`UPDATE cassa SET email_inviata = now() - interval '1 day'`);
  email = [];
  produzione();
  await notte(new Date('2026-12-04T03:00:00Z'));
  assert.equal(email[0].subject, 'Chiusure cassa: nessuna ricevuta');

  sviluppo();
  await invia(anna, { giorno: '2026-12-01', turno: 'Pranzo' });
  produzione(true);
  assert.equal((await notte(new Date('2026-12-05T03:00:00Z'))).email, false);
  const [{ n }] = await q(`SELECT count(*)::int n FROM cassa WHERE email_inviata IS NULL`);
  assert.equal(n, 1, 'put back');
  sviluppo();
});

test('cron needs the secret; the prova button shows the text and is Gabriele-only', async () => {
  process.env.CRON_SECRET = 's'.repeat(32);
  assert.equal((await chiama(cassa, 'GET', undefined, { headers: { authorization: 'Bearer nope' } })).code, 401);
  const ok = await chiama(cassa, 'GET', undefined, { headers: { authorization: 'Bearer ' + 's'.repeat(32) } });
  assert.equal(ok.code, 200);
  assert.equal(ok.body.testo, undefined, 'no figures in the cron response');
  assert.equal((await chiama(cassa, 'POST', { prova: true }, {}, anna.jar)).code, 403);
  const p = await chiama(cassa, 'POST', { prova: true }, {}, g.jar);
  assert.equal(p.code, 200);
  assert.equal(typeof p.body.testo, 'string');
});

test('Gabriele ticks the right in Modifica; a manager cannot', async () => {
  const TUTTO = { sedi: ['Bianconi'], reparti: ['Sala'] };
  const r = await chiama(persone, 'POST', { persona: bruno.id, azione: 'modifica', ruolo: 'staff', approva: false, gestisce: false, cassa: true, ...TUTTO }, {}, g.jar);
  assert.equal(r.code, 200);
  assert.equal((await invia(bruno)).code, 200, 'applies at once');
  const lista = (await chiama(persone, 'GET', undefined, {}, g.jar)).body;
  assert.equal(lista.find(p => p.id === bruno.id).cassa, true);
  // Saving without the field keeps it (older Gestione pages).
  await chiama(persone, 'POST', { persona: bruno.id, azione: 'modifica', ruolo: 'staff', approva: false, gestisce: false, ...TUTTO }, {}, g.jar);
  assert.equal((await q(`SELECT puo_cassa FROM persone WHERE id = $1`, [bruno.id]))[0].puo_cassa, true);

  const m = await conSessione('Marta', 'manager');
  await q(`UPDATE persone SET puo_gestire = true WHERE id = $1`, [m.id]);
  const no = await chiama(persone, 'POST', { persona: anna.id, azione: 'modifica', cassa: false, sedi: ['Bianconi'], reparti: ['Sala'] }, {}, m.jar);
  assert.equal(no.code, 403);
  assert.equal((await q(`SELECT puo_cassa FROM persone WHERE id = $1`, [anna.id]))[0].puo_cassa, true);
});
