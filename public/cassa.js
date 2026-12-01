// Chiusura cassa: Gabriele's end-of-shift form. The server checks everything again and emails Gabriele every night.
// Uses $, esc, api, vai, st, scelte, sessione, SEDI, PAGAMENTI from app.js.
const K = {sede: "", turno: ""}, BOZZA = "annare-cassa-bozza", CAMPI = ["k-giorno", "k-coperti", "k-incasso", "k-fisc", "k-cassa", "k-nota"];

// "1.845,56", "1845,56" and "1845.56" are all 1845.56. null = empty, NaN = not a number.
function num(s){s=String(s||"").replace(/[€\s]/g,"");if(!s)return null;
  if(s.includes(","))s=s.replace(/\./g,"").replace(",",".");
  else if((s.match(/\./g)||[]).length>1)s=s.replace(/\./g,"");
  const n=Number(s);return isFinite(n)&&n>=0?n:NaN}
const fmt=n=>n==null||isNaN(n)?"–":n.toLocaleString("it-IT",{minimumFractionDigits:2,maximumFractionDigits:2})+" €";
const sgn=n=>n==null||isNaN(n)?"–":(n>=0.005?"+":"")+fmt(n);
// Sera ends after midnight: until 6 in the morning it is still yesterday's evening.
function giornoDiOggi(){const d=new Date();if(d.getHours()<6)d.setDate(d.getDate()-1);return d.toLocaleDateString("sv-SE")}
const turnoDiOra=()=>{const h=new Date().getHours();return h>=6&&h<17?"Pranzo":"Sera"};
const pagamenti=()=>[...document.querySelectorAll("#k-pag [data-pag]")];

function conti(){
  const v={incasso:num($("#k-incasso").value),fisc:num($("#k-fisc").value),cassa:num($("#k-cassa").value)};
  const pag=pagamenti().map(i=>[i.dataset.pag,num(i.value)]);
  const el=pag.reduce((a,[,n])=>a+(n||0),0);
  const tot=v.incasso==null?null:v.incasso-el;
  return {v,pag,el,diff:v.incasso!=null&&v.fisc!=null?v.incasso-v.fisc:null,tot,dc:tot!=null&&v.cassa!=null?v.cassa-tot:null};
}
function riepilogo(){
  const c=conti(),colore=n=>n==null||isNaN(n)||Math.abs(n)<0.005?"":n>0?"piu-soldi":"meno-soldi";
  const riga=(t,val,cl="",forte)=>`<div class="riga${forte?" forte":""}"><span class="nome">${t}</span><b class="${cl}">${val}</b></div>`;
  $("#k-riep").innerHTML=riga("Differenza A − B",sgn(c.diff),colore(c.diff))+riga("Totale pagamenti elettronici",fmt(c.el))+
    riga("Tot (contanti attesi)",fmt(c.tot),"",true)+riga("In cassa",fmt(c.v.cassa))+riga("Differenza cassa",sgn(c.dc),colore(c.dc));
  const b={sede:K.sede,turno:K.turno,pag:Object.fromEntries(pagamenti().map(i=>[i.dataset.pag,i.value]))};
  for(const id of CAMPI)b[id]=$("#"+id).value;
  try{localStorage.setItem(BOZZA,JSON.stringify(b))}catch(e){}
}

function apriCassa(){
  $("#chi-cassa").textContent=st.nome;$("#err-cassa").textContent="";$("#k-fatto").hidden=true;$("#f-cassa").hidden=false;
  $("#k-pag").innerHTML=PAGAMENTI.map(p=>`<label class="importo"><span>${esc(p)}</span><input class="campo" data-pag="${esc(p)}" inputmode="decimal" placeholder="0,00"></label>`).join("");
  let b=null;try{b=JSON.parse(localStorage.getItem(BOZZA)||"null")}catch(e){}
  if(b){for(const id of CAMPI)$("#"+id).value=b[id]??"";for(const i of pagamenti())i.value=b.pag?.[i.dataset.pag]??"";K.sede=b.sede||K.sede;K.turno=b.turno||""}
  if(!$("#k-giorno").value)$("#k-giorno").value=giornoDiOggi();
  if(!K.turno)K.turno=turnoDiOra();
  const sedi=SEDI.filter(s=>!st.sedi||st.sedi.includes(s));
  if(!sedi.includes(K.sede))K.sede=sedi.length===1?sedi[0]:"";
  $("#k-dove").hidden=sedi.length===1;
  scelte($("#k-sedi"),sedi.map(s=>[s,""]),K.sede,v=>{K.sede=v;riepilogo()});
  scelte($("#k-turni"),[["Pranzo",""],["Sera",""]],K.turno,v=>{K.turno=v;riepilogo()});
  riepilogo();vai("cassa");
}
$("#vai-cassa").onclick=apriCassa;
$("#f-cassa").addEventListener("input",()=>{riepilogo();$("#err-cassa").textContent=""});

$("#f-cassa").onsubmit=async e=>{
  e.preventDefault();
  const err=$("#err-cassa"),btn=$("#k-invia"),c=conti(),cop=$("#k-coperti").value.trim();
  const manca=[!K.sede&&"sede",!$("#k-giorno").value&&"data",!K.turno&&"turno",c.v.incasso==null&&"incasso",c.v.cassa==null&&"in cassa"].filter(Boolean);
  if([c.v.incasso,c.v.fisc,c.v.cassa,...c.pag.map(p=>p[1])].some(n=>Number.isNaN(n))){err.textContent="Controlla gli importi: scrivi solo numeri, con la virgola per i centesimi.";return}
  if(cop&&!/^\d{1,4}$/.test(cop)){err.textContent="Controlla i coperti: solo numeri.";return}
  if(manca.length){err.textContent="Manca: "+manca.join(", ")+".";return}
  if(btn.disabled)return;
  const corpo={sede:K.sede,giorno:$("#k-giorno").value,turno:K.turno,coperti:cop?Number(cop):null,incasso:c.v.incasso,fisc:c.v.fisc,cassa:c.v.cassa,
    pagamenti:Object.fromEntries(c.pag.filter(p=>p[1]!=null)),nota:$("#k-nota").value};
  btn.disabled=true;btn.textContent="Invio";err.textContent="";
  try{
    const r=await api("/api/cassa","POST",corpo);
    if(r.status===401){st.dopo="cassa";return sessione()}
    if(!r.ok){err.textContent=(r.d.errore||"Non sono riuscito a inviarla.")+" La chiusura non è partita.";return}
    try{localStorage.removeItem(BOZZA)}catch(x){}
    const [y,m,d]=corpo.giorno.split("-");
    $("#k-fatto").innerHTML=`<p><b>Chiusura inviata.</b></p><p>${esc(corpo.sede)}, ${d}/${m}/${y}, ${corpo.turno.toLowerCase()}. ${r.d.sostituita?"Ha sostituito quella mandata prima. ":""}Gabriele la riceve per email stanotte.</p>`;
    $("#k-fatto").hidden=false;$("#f-cassa").hidden=true;
    for(const id of CAMPI)$("#"+id).value="";for(const i of pagamenti())i.value="";K.turno="";
    window.scrollTo(0,0);
  }finally{btn.disabled=false;btn.textContent="Invia la chiusura"}
};
