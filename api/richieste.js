// Staff requests. POST new (split: Tuesday categories go in the next order that closes, the rest on Friday);
// PUT/DELETE ?id= own request until its order closes; GET own requests (open and recent).
import { entrata } from './_sessioni.js';
import { valida, dove, martedi } from './_prodotti.js';
import { settimanaDi, martediDi, settimanaDopo, scadenza, giorno } from './_settimana.js';
import { registra } from './_registro.js';
import { q, tx } from './_db.js';

// Tests set globalThis.__ora to move the clock.
export const adesso = () => globalThis.__ora?.() ?? new Date();
const APERTA = `NOT EXISTS (SELECT 1 FROM settimane s WHERE s.settimana = $1::date)`;
const CHIUSA = "Questa richiesta è già nell'ordine chiuso.";
const FUORI = { errore: 'Non puoi ordinare per questa sede o questo reparto.' };

// The order a new request goes into: the next Friday, or for Tuesday categories whichever closes first.
// An order closed early (prova button) is skipped for the same day a week later.
export async function settimanaAperta(ora = adesso(), veloce = false) {
  const aperta = async w => (await q(`SELECT 1 FROM settimane WHERE settimana = $1`, [w])).length ? settimanaDopo(w) : w;
  const ven = await aperta(settimanaDi(ora));
  if (!veloce) return ven;
  const mar = await aperta(martediDi(ora));
  return mar < ven ? mar : ven;
}

export default async function handler(req, res) {
  const e = await entrata(req, res, 'persona');
  if (!e) return;
  const io = e.persona.id;

  if (req.method === 'GET') return res.status(200).json(await elenco(io));

  if (req.method === 'POST') {
    const v = valida(req.body);
    if (v.errore) return res.status(400).json(v);
    if (!dove(e.persona, v.sede, v.reparto)) return res.status(403).json(FUORI);
    const ven = await settimanaAperta(), mar = await settimanaAperta(adesso(), true);
    const svelte = v.righe.filter(r => martedi(v.reparto, r.cat)), resto = v.righe.filter(r => !martedi(v.reparto, r.cat));
    const parti = mar === ven || !svelte.length ? [[ven, v.righe]] : [[mar, svelte], ...(resto.length ? [[ven, resto]] : [])];
    const fatte = await tx(parti.map(([w, righe]) => [`INSERT INTO richieste (persona_id, settimana, sede, reparto, righe, nota)
      SELECT $2, $1::date, $3, $4, $5, $6 WHERE ${APERTA} RETURNING id`, [w, io, v.sede, v.reparto, JSON.stringify(righe), v.nota]]));
    if (fatte.some(r => !r.length)) {
      await q(`DELETE FROM richieste WHERE id = ANY($1::int[])`, [fatte.flat().map(r => r.id)]);
      return res.status(409).json({ errore: "L'ordine si è appena chiuso. Riprova: la richiesta andrà nel prossimo." });
    }
    const out = parti.map(([settimana], i) => ({ id: fatte[i][0].id, settimana }));
    for (const p of out) await registra(io, 'richiesta-creata', { richiesta: p.id });
    return res.status(200).json({ ...out[0], parti: out });
  }

  if (req.method !== 'PUT' && req.method !== 'DELETE') return res.status(405).end();
  const id = Number(req.query?.id);
  const [r] = Number.isInteger(id) ? await q(`SELECT id, settimana::text FROM richieste WHERE id = $1 AND persona_id = $2 AND annullata IS NULL`, [id, io]) : [];
  if (!r) return res.status(404).json({ errore: 'Richiesta non trovata.' });
  if (adesso() >= scadenza(r.settimana)) return res.status(409).json({ errore: CHIUSA });

  let fatta;
  if (req.method === 'PUT') {
    const v = valida(req.body);
    if (v.errore) return res.status(400).json(v);
    if (!dove(e.persona, v.sede, v.reparto)) return res.status(403).json(FUORI);
    if (giorno(r.settimana) === 'martedì' && v.righe.some(l => !martedi(v.reparto, l.cat)))
      return res.status(400).json({ errore: "Nell'ordine del martedì vanno solo verdura, erbe aromatiche e frutta. Il resto mandalo con una nuova richiesta." });
    fatta = await q(`UPDATE richieste SET sede = $3, reparto = $4, righe = $5, nota = $6, modificata = now()
      WHERE id = $2 AND ${APERTA} RETURNING id`, [r.settimana, id, v.sede, v.reparto, JSON.stringify(v.righe), v.nota]);
  } else {
    fatta = await q(`UPDATE richieste SET annullata = now() WHERE id = $2 AND ${APERTA} RETURNING id`, [r.settimana, id]);
  }
  if (!fatta.length) return res.status(409).json({ errore: CHIUSA });
  await registra(io, req.method === 'PUT' ? 'richiesta-modificata' : 'richiesta-annullata', { richiesta: id });
  return res.status(200).json({ ok: true });
}

const ESITO = { approvato: 'approvato', rifiutato: 'non_approvato' };

async function elenco(io) {
  const settimana = await settimanaAperta();
  const aperte = await q(`SELECT id, settimana::text, sede, reparto, righe, nota, creata FROM richieste r
    WHERE persona_id = $1 AND annullata IS NULL AND NOT EXISTS (SELECT 1 FROM settimane s WHERE s.settimana = r.settimana)
    ORDER BY settimana, id`, [io]);
  const chiuse = await q(`SELECT r.id, r.settimana::text, r.sede, r.reparto, r.righe, r.nota, o.stato, o.righe AS o_righe, o.righe_originali AS o_orig
    FROM richieste r JOIN settimane s ON s.settimana = r.settimana
    LEFT JOIN ordini o ON o.settimana = r.settimana AND o.sede = r.sede AND o.reparto = r.reparto
    WHERE r.persona_id = $1 AND r.annullata IS NULL
      AND r.settimana IN (SELECT settimana FROM settimane ORDER BY settimana DESC LIMIT 4)
    ORDER BY r.settimana DESC, r.id DESC`, [io]);
  const passate = chiuse.map(({ stato, o_righe, o_orig, ...r }) => ({
    ...r, esito: ESITO[stato] ?? 'in_attesa',
    // When Gabriele changed a line's total, show it next to the line.
    righe: r.righe.map(l => {
      const i = (o_righe ?? []).findIndex(x => x.cat === l.cat && x.nome === l.nome && x.chi?.some(c => c.richiesta === r.id));
      return i >= 0 && o_orig[i].q !== o_righe[i].q ? { ...l, cambio: { prima: o_orig[i].q, dopo: o_righe[i].q } } : l;
    }),
  }));
  return { settimana, scadenza: scadenza(settimana).toISOString(), aperte, passate };
}
